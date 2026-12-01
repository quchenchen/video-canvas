package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/pluginmeta"
)

// 契约 §3：准备阶段的结果放进 buildSubmitRequest 的 ctx.prepared；
// 重试时 Task.Prepared 已有值，宿主跳过准备阶段，仍要把它交给插件。
func TestExecutorSubmitPassesPreparedToBuildSubmitRequest(t *testing.T) {
	const code = `
module.exports = {
  buildPrepareRequests: function(ctx) { return [{method: "GET", path: "/prep"}]; },
  parsePrepareResponses: function(ctx, resps) { return {token: resps[0].body.token}; },
  buildSubmitRequest: function(ctx) {
    return {method: "POST", path: "/run", json: {token: ctx.prepared ? ctx.prepared.token : "none"}};
  },
  parseSubmitResponse: function(ctx, resp) {
    return {immediate: {status: "succeeded", outputs: [{type: "text", text: "ok"}]}};
  }
};`

	var mu sync.Mutex
	var prepCalls int
	var gotToken string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/prep" {
			prepCalls++
			_, _ = w.Write([]byte(`{"token":"fresh"}`))
			return
		}
		body := map[string]string{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		gotToken = body["token"]
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()

	exec := testExecutor(t, code, "")
	snap := testSnapshot(upstream.URL, code, modelcfg.KindText, pluginmeta.Auth{Type: pluginmeta.AuthNone})
	in := provider.SubmitInput{Task: provider.TaskRef{ID: 1}, Input: map[string]any{"prompt": "hi"}}

	if _, err := exec.Submit(context.Background(), snap, in); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if prepCalls != 1 || gotToken != "fresh" {
		t.Fatalf("首次提交应先准备再带上结果：prepCalls=%d token=%q", prepCalls, gotToken)
	}
	mu.Unlock()

	in.Task.Prepared = json.RawMessage(`{"token":"persisted"}`)
	if _, err := exec.Submit(context.Background(), snap, in); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if prepCalls != 1 || gotToken != "persisted" {
		t.Fatalf("重试应跳过准备并使用已持久化的结果：prepCalls=%d token=%q", prepCalls, gotToken)
	}
}

// 契约 §3：准备请求最多 16 个。上限要容得下官方模型的合法输入：自建 ComfyUI 每个参考素材单独上传一次，
// 海螺 H3 多参考一次最多 12 个素材（图 9 / 视频 3 / 音频 3，合计 12），H3-Image 最多 16 张参考图。
// 上限以内逐个执行；超出时按插件级失败，一个请求也不发。
func TestExecutorPrepareRequestLimit(t *testing.T) {
	for _, tc := range []struct {
		n      int
		wantOK bool
	}{{12, true}, {16, true}, {17, false}} {
		code := fmt.Sprintf(`
module.exports = {
  buildPrepareRequests: function(ctx) {
    var out = [];
    for (var i = 0; i < %d; i++) out.push({method: "GET", path: "/prep"});
    return out;
  },
  parsePrepareResponses: function(ctx, resps) { return {count: resps.length}; },
  buildSubmitRequest: function(ctx) { return {method: "POST", path: "/run", json: {count: ctx.prepared.count}}; },
  parseSubmitResponse: function(ctx, resp) {
    return {immediate: {status: "succeeded", outputs: [{type: "text", text: "ok"}]}};
  }
};`, tc.n)

		var mu sync.Mutex
		var prepCalls int
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			defer mu.Unlock()
			if r.URL.Path == "/prep" {
				prepCalls++
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{}`))
		}))

		exec := testExecutor(t, code, "")
		snap := testSnapshot(upstream.URL, code, modelcfg.KindText, pluginmeta.Auth{Type: pluginmeta.AuthNone})
		_, err := exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1}, Input: map[string]any{"prompt": "hi"}})
		upstream.Close()

		mu.Lock()
		calls := prepCalls
		mu.Unlock()
		if tc.wantOK {
			if err != nil || calls != tc.n {
				t.Fatalf("%d 个准备请求在上限以内，应全部执行：err=%v calls=%d", tc.n, err, calls)
			}
			continue
		}
		var pe *provider.Error
		if err == nil || !errors.As(err, &pe) || !pe.PluginFault || calls != 0 {
			t.Fatalf("%d 个准备请求超出上限，应按插件级失败且一个不发：err=%v calls=%d", tc.n, err, calls)
		}
	}
}
