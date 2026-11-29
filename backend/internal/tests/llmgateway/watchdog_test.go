package llmgateway_test

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/llmgateway"
)

// 上游连着、一直发心跳（注释行）却一个事件都没有：空闲计时被注释行反复重置，只有首事件看门狗能收它。
// 这种形状在反向代理后面很常见（nginx / LiteLLM 会先发注释行保活，模型那边其实已经卡住）。
func TestStream_FirstEventWatchdogCatchesHeartbeatOnlyStream(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/event-stream")
		f := w.(http.Flusher)
		for i := 0; i < 200; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			fmt.Fprint(w, ": ping\n\n") // 注释行：不是事件，但会重置空闲计时
			f.Flush()
			time.Sleep(20 * time.Millisecond)
		}
	})
	rec := &recorder{}
	// 空闲与停滞都设成 250 毫秒（首事件预算取两者较大的那个）：心跳每 20 毫秒一行，
	// 空闲计时永远被重置，只有首事件看门狗能收。
	g := observed(rec, func(o *llmgateway.Options) {
		o.IdleTimeout = 250 * time.Millisecond
		o.ContentStall = 250 * time.Millisecond
	})

	start := time.Now()
	_, err := streamOnce(t, g, target(up))
	if !errors.Is(err, llmgateway.ErrFirstEvent) {
		t.Fatalf("应返回 ErrFirstEvent，实际 %v", err)
	}
	// 与空闲超时同族：自动重试与日志归类都按 ErrIdleTimeout 走。
	if !errors.Is(err, llmgateway.ErrIdleTimeout) {
		t.Errorf("ErrFirstEvent 应满足 errors.Is(err, ErrIdleTimeout): %v", err)
	}
	// 250ms 首事件预算 × 两次尝试（一个字节都没交付过，自动重试一次）+ 调度余量；
	// 看门狗没生效时会一直跟到 5 秒 ctx 超时。
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("首事件看门狗没生效，耗时 %v", d)
	}
	recs := rec.all()
	if len(recs) != 2 {
		t.Fatalf("没交付任何内容时应自动重试一次，实际 %d 次", len(recs))
	}
	for _, r := range recs {
		if r.Watchdog != llmgateway.WatchdogFirstEvent {
			t.Errorf("应记为 first_event，实际 %q", r.Watchdog)
		}
	}
}

// 心跳只说明连接活着，不等于在生成；但也不能用「完全没字节」那一档去判死它——
// 首事件预算取空闲与停滞的较大者，心跳期间至少和完全静默一样有耐心。
func TestStream_HeartbeatsGetAtLeastIdlePatience(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/event-stream")
		f := w.(http.Flusher)
		for i := 0; i < 20; i++ {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(30 * time.Millisecond):
			}
			fmt.Fprint(w, ": ping\n\n")
			f.Flush()
		}
		sse(w, chunk(`{"content":"终于来了"}`, "stop"), "[DONE]")
	})
	// 空闲 150ms 远短于 600ms 的心跳期：若首事件用了空闲预算，这里会被判 idle。
	g := gateway(func(o *llmgateway.Options) { o.IdleTimeout = 150 * time.Millisecond })
	res, err := streamOnce(t, g, target(up))
	if err != nil {
		t.Fatalf("心跳期间不该判超时: %v", err)
	}
	if res.Text != "终于来了" {
		t.Errorf("text=%q", res.Text)
	}
}

// finish_reason 已到（正文完整）、结束帧迟到时，正文停滞看门狗不能抢先掐掉一次已经成功的调用。
func TestStream_FinishGraceNotPreemptedByContentStall(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"完整正文"}`, "stop"))
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
		}
	})
	rec := &recorder{}
	// 停滞预算 50ms 远短于 400ms 宽限：宽限一起表就必须停掉停滞计时，否则先撞停滞。
	g := observed(rec, func(o *llmgateway.Options) {
		o.ContentStall = 50 * time.Millisecond
		o.FinishGrace = 400 * time.Millisecond
	})
	res, err := streamOnce(t, g, target(up))
	if err != nil {
		t.Fatalf("有 finish_reason 就该按成功收尾: %v", err)
	}
	if res.Text != "完整正文" || res.FinishReason != "stop" {
		t.Errorf("res=%+v", res)
	}
	recs := rec.all()
	if len(recs) != 1 || recs[0].Watchdog != llmgateway.WatchdogGrace {
		t.Fatalf("应记为 grace 收尾，实际 %+v", recs)
	}
}

// 停滞预算按输入上下文放大：长上下文模型想得更久，固定阈值会误杀正常请求。只加不减。
func TestStallBudget(t *testing.T) {
	cases := []struct {
		name   string
		base   time.Duration
		tokens int
		want   time.Duration
	}{
		{"短上下文按配置", 3 * time.Minute, 8_000, 3 * time.Minute},
		{"五万上下文抬到 4 分钟", 3 * time.Minute, 50_000, 4 * time.Minute},
		{"十万上下文抬到 5 分钟", 3 * time.Minute, 100_000, 5 * time.Minute},
		{"显式配得更大就不动", 10 * time.Minute, 120_000, 10 * time.Minute},
		{"没配置用默认 3 分钟", 0, 1_000, 3 * time.Minute},
		{"超过上限按上限收", 20 * time.Minute, 1_000, 15 * time.Minute},
	}
	for _, c := range cases {
		if got := llmgateway.StallBudget(c.base, c.tokens); got != c.want {
			t.Errorf("%s：StallBudget(%v, %d) = %v，应为 %v", c.name, c.base, c.tokens, got, c.want)
		}
	}
}

// Token 估算只用来挑预算量级：ASCII 按 4 字节 1 token，中文按 1 字符 1 token。
func TestEstimatePromptTokens(t *testing.T) {
	cases := []struct {
		in   string
		want int
	}{
		{"abcd", 1},
		{"中文", 2},
		{`{"a":"b"}`, 2},
		{"", 0},
		{strings.Repeat("长", 1_000), 1_000},
	}
	for _, c := range cases {
		if got := llmgateway.EstimatePromptTokens([]byte(c.in)); got != c.want {
			t.Errorf("EstimatePromptTokens(%q) = %d，应为 %d", c.in, got, c.want)
		}
	}
}

// 生效预算要进调用日志：长上下文下 stall 被自动抬到至少 4 分钟，正常结束不记看门狗。
func TestStream_RecordsBudgetsAndScalesStallWithContext(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"好"}`, "stop"), "[DONE]")
	})
	rec := &recorder{}
	g := observed(rec) // 默认空闲 2 秒、停滞 3 分钟
	long := strings.Repeat("长", 60_000)
	req := llmgateway.Request{Messages: []llmgateway.Message{userMsg(long)}}
	if _, err := g.Stream(ctxTimeout(t, 5*time.Second), target(up), req, func(llmgateway.Event) {}); err != nil {
		t.Fatal(err)
	}
	recs := rec.all()
	if len(recs) != 1 {
		t.Fatalf("应只回调一次，实际 %d", len(recs))
	}
	r := recs[0]
	if r.StallFor < 4*time.Minute {
		t.Errorf("六万 token 的输入应把停滞预算抬到至少 4 分钟，实际 %v", r.StallFor)
	}
	if r.IdleFor != 2*time.Second {
		t.Errorf("空闲预算应等于网关配置，实际 %v", r.IdleFor)
	}
	if r.Watchdog != "" {
		t.Errorf("正常结束不该记看门狗，实际 %q", r.Watchdog)
	}
}
