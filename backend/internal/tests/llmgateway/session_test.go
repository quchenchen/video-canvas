package llmgateway_test

import (
	"context"
	"net/http"
	"testing"

	"video-canvas/internal/llmgateway"
)

// 上游按 (API Key, Model, Session ID) 钉同一个渠道账号，Session ID 靠 X-Trace-Id 传。
// 带上会话标识时，网关必须把请求头原样发给上游；不带时不能凭空造一个。

func TestStreamSendsSessionIDAsTraceHeader(t *testing.T) {
	u := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"hi"}`, "stop"))
	})

	ctx := llmgateway.WithSession(context.Background(), "drama-job-42")
	if _, err := gateway().Stream(ctx, target(u), llmgateway.Request{Messages: []llmgateway.Message{userMsg("hi")}}, func(llmgateway.Event) {}); err != nil {
		t.Fatalf("Stream: %v", err)
	}

	reqs := u.requests()
	if len(reqs) != 1 {
		t.Fatalf("上游收到 %d 个请求，想 1 个", len(reqs))
	}
	if got := reqs[0].Header.Get("X-Trace-Id"); got != "drama-job-42" {
		t.Errorf("X-Trace-Id = %q，想 %q", got, "drama-job-42")
	}
}

func TestStreamWithoutSessionSendsNoTraceHeader(t *testing.T) {
	u := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"hi"}`, "stop"))
	})

	if _, err := gateway().Stream(context.Background(), target(u), llmgateway.Request{Messages: []llmgateway.Message{userMsg("hi")}}, func(llmgateway.Event) {}); err != nil {
		t.Fatalf("Stream: %v", err)
	}

	reqs := u.requests()
	if len(reqs) != 1 {
		t.Fatalf("上游收到 %d 个请求，想 1 个", len(reqs))
	}
	if got := reqs[0].Header.Get("X-Trace-Id"); got != "" {
		t.Errorf("没设会话却发了 X-Trace-Id=%q", got)
	}
}

func TestWithSessionEmptyIDIsNoop(t *testing.T) {
	u := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"hi"}`, "stop"))
	})

	ctx := llmgateway.WithSession(context.Background(), "")
	if got := llmgateway.SessionFrom(ctx); got != "" {
		t.Fatalf("空会话标识读出了 %q", got)
	}
	if _, err := gateway().Stream(ctx, target(u), llmgateway.Request{Messages: []llmgateway.Message{userMsg("hi")}}, func(llmgateway.Event) {}); err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if got := u.requests()[0].Header.Get("X-Trace-Id"); got != "" {
		t.Errorf("空会话标识发出了 X-Trace-Id=%q", got)
	}
}

func TestSessionSurvivesDerivedContext(t *testing.T) {
	u := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"hi"}`, "stop"))
	})

	// 网关内部会从 ctx 派生出带取消的 ctx，值必须跟着走。
	base := llmgateway.WithSession(context.Background(), "agent-run-abc")
	ctx, cancel := context.WithCancel(base)
	defer cancel()

	if _, err := gateway().Stream(ctx, target(u), llmgateway.Request{Messages: []llmgateway.Message{userMsg("hi")}}, func(llmgateway.Event) {}); err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if got := u.requests()[0].Header.Get("X-Trace-Id"); got != "agent-run-abc" {
		t.Errorf("派生 ctx 后 X-Trace-Id = %q，想 %q", got, "agent-run-abc")
	}
}

func TestStreamRawSendsSessionID(t *testing.T) {
	u := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"hi"}`, "stop"))
	})

	ctx := llmgateway.WithSession(context.Background(), "agent-run-xyz")
	body := []byte(`{"model":"gpt-up","messages":[{"role":"user","content":"hi"}],"stream":true}`)
	if _, err := gateway().StreamRaw(ctx, target(u), body, llmgateway.RawLimits{}, func(llmgateway.Event) {}, func([]byte) {}); err != nil {
		t.Fatalf("StreamRaw: %v", err)
	}
	if got := u.requests()[0].Header.Get("X-Trace-Id"); got != "agent-run-xyz" {
		t.Errorf("StreamRaw 的 X-Trace-Id = %q，想 %q", got, "agent-run-xyz")
	}
}
