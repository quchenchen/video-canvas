// 本文件：提交阶段按「请求是否已发给上游」判定结果未知（契约 §8：提交请求已发出但没收到完整响应 → submit_unknown）。
// 上游一旦收到提交请求就可能已经受理、计费，这时自动重提会让上游多建任务、重复计费；
// 只有请求确定没发出去（拨号、DNS 失败、内网拦截）才照常重试。

package plugin_test

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/plugin"
	"video-canvas/internal/provider/pluginmeta"
	"video-canvas/internal/provider/pluginrunner"
)

// asyncSubmitCode 是一个普通的异步插件：提交返回 JSON，查询返回运行中。
const asyncSubmitCode = `
module.exports = {
  buildSubmitRequest: function(ctx) { return {method: "POST", path: "/submit", json: {prompt: ctx.input.prompt}}; },
  parseSubmitResponse: function(ctx, resp) { return {providerTaskId: "t1"}; },
  buildQueryRequest: function(ctx) { return {method: "GET", path: "/query"}; },
  parseQueryResponse: function(ctx, resp) { return {status: "running"}; }
};`

func asyncSnapshot(baseURL string) *provider.Snapshot {
	snap := testSnapshot(baseURL, asyncSubmitCode, modelcfg.KindText, pluginmeta.Auth{Type: pluginmeta.AuthNone})
	snap.Plugin.Meta.Endpoints = map[string]pluginmeta.Endpoint{modelcfg.KindText: {Mode: pluginmeta.ModeAsync}}
	return snap
}

// readThenDrop 读完整个请求（上游已经收到并受理），然后不回任何响应、直接断开连接。
func readThenDrop(hits *atomic.Int32) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		hits.Add(1)
		if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
			_ = conn.Close()
		}
	}
}

func submitOnce(t *testing.T, exec *plugin.Executor, snap *provider.Snapshot) error {
	t.Helper()
	_, err := exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "hi"}})
	return err
}

// 异步插件：请求完整发出后连接断开，上游可能已经建好任务，不能按可重试处理（否则 worker 会再提交、上游多建任务）。
func TestExecutorSubmitDisconnectAfterSentIsUnknown(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(readThenDrop(&hits))
	defer up.Close()

	err := submitOnce(t, testExecutor(t, asyncSubmitCode, ""), asyncSnapshot(up.URL))
	var pe *provider.Error
	if !errors.As(err, &pe) || pe.Class != provider.ClassSubmitUnknown {
		t.Fatalf("请求发出后断开应判为 submit_unknown：%v", err)
	}
	if hits.Load() != 1 {
		t.Fatalf("上游应只收到 1 次提交：%d", hits.Load())
	}
}

// 已经收到 2xx 响应头、读响应体时断开：上游肯定已经受理，同样是结果未知。
func TestExecutorSubmitBodyCutAfterHeadersIsUnknown(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":`))
		w.(http.Flusher).Flush()
		panic(http.ErrAbortHandler) // 响应体没写完就断开
	}))
	defer up.Close()

	err := submitOnce(t, testExecutor(t, asyncSubmitCode, ""), asyncSnapshot(up.URL))
	if provider.ClassOf(err) != provider.ClassSubmitUnknown {
		t.Fatalf("响应体读到一半断开应判为 submit_unknown：%v", err)
	}
}

// 请求没发出去（连接被拒）：上游不可能受理，照常可重试。
func TestExecutorSubmitNotSentStaysRetryable(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close() // 端口已关闭，拨号会被拒绝

	err = submitOnce(t, testExecutor(t, asyncSubmitCode, ""), asyncSnapshot("http://"+addr))
	if provider.ClassOf(err) != provider.ClassRetryable {
		t.Fatalf("请求没发出去应照常可重试：%v", err)
	}
}

// 查询阶段断开不涉及重复建任务，照常可重试。
func TestExecutorQueryDisconnectStaysRetryable(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(readThenDrop(&hits))
	defer up.Close()

	_, err := testExecutor(t, asyncSubmitCode, "").Query(context.Background(), asyncSnapshot(up.URL), provider.TaskRef{ID: 1, UserID: 9, ProviderTaskID: "t1"})
	if provider.ClassOf(err) != provider.ClassRetryable {
		t.Fatalf("查询阶段断开应照常可重试：%v", err)
	}
}

// failingSaver 模拟边读边存时失败（读响应体中断或存储不可用）。
type failingSaver struct{}

func (failingSaver) SaveGenerated(_ context.Context, in provider.SaveGeneratedInput) (*model.Asset, string, error) {
	_, _ = io.Copy(io.Discard, in.Body)
	return nil, "", errors.New("存储不可用")
}

// 同步接口直接返回二进制（如语音合成）：上游已经生成并计费，存储失败时重提会重复计费，按结果未知处理。
func TestExecutorSyncBinarySubmitSaveFailureIsUnknown(t *testing.T) {
	const code = `
module.exports = {
  buildSubmitRequest: function(ctx) { return {method: "POST", path: "/tts", json: {text: ctx.input.prompt}, responseType: "binary"}; },
  parseSubmitResponse: function(ctx, resp) { return {immediate: {status: "succeeded", outputs: [{type: "asset"}]}}; }
};`
	var hits atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write([]byte("MP3"))
	}))
	defer up.Close()

	runner := plugin.NewInProcessRunnerClient(pluginrunner.NewServer(pluginrunner.Options{}).Handler())
	exec := plugin.New(plugin.Options{Runner: runner, Codes: codeStore{"code": code}, Secrets: secretResolver{}, IPAllowed: allowLoopback, Saver: failingSaver{}})
	snap := testSnapshot(up.URL, code, modelcfg.KindAudio, pluginmeta.Auth{Type: pluginmeta.AuthNone})
	snap.Plugin.Meta.Endpoints = map[string]pluginmeta.Endpoint{modelcfg.KindAudio: {Mode: pluginmeta.ModeSync}}

	err := submitOnce(t, exec, snap)
	if provider.ClassOf(err) != provider.ClassSubmitUnknown || hits.Load() != 1 {
		t.Fatalf("同步二进制提交存储失败应判为 submit_unknown（上游收到 %d 次）：%v", hits.Load(), err)
	}
}

// image_json 的既有行为与提示文案不变。
func TestExecutorImageJSONDisconnectKeepsMessage(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(readThenDrop(&hits))
	defer up.Close()
	env := newOpenAIImageEnv(t)
	_, err := env.submit(t, up.URL, "gpt-image-1", map[string]any{"prompt": "p"})
	var pe *provider.Error
	if !errors.As(err, &pe) || pe.Class != provider.ClassSubmitUnknown || pe.Message != "图片提交结果未知，请核对上游计费" {
		t.Fatalf("image_json 断开的分类与文案应保持不变：%v", err)
	}
}
