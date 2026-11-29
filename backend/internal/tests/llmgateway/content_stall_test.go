package llmgateway_test

import (
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"video-canvas/internal/llmgateway"
)

// thinkingChunk 是一个只有思考增量、没有正文的块。
func thinkingChunk(text string) string {
	return chunk(fmt.Sprintf(`{"reasoning_content":%q}`, text), "")
}

// 上游一直在发思考增量、正文一个字都不出、也不结束：这是 2026-11-27 线上分镜失败的真实形状
// （130KB 数据里 24.8K token 全是思考，正文只有 904 字）。空闲看门狗被每一行重置，只有正文停滞看门狗能收它。
func TestStream_ContentStallWhenOnlyThinkingFlows(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/event-stream")
		f := w.(http.Flusher)
		for i := 0; i < 80; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			fmt.Fprintf(w, "data: %s\n\n", thinkingChunk("继续思考"))
			f.Flush()
			time.Sleep(30 * time.Millisecond)
		}
	})
	g := gateway(func(o *llmgateway.Options) { o.ContentStall = 200 * time.Millisecond })
	start := time.Now()
	res, err := streamOnce(t, g, target(up))
	if !errors.Is(err, llmgateway.ErrContentStall) {
		t.Fatalf("应返回 ErrContentStall，实际 %v", err)
	}
	// 200ms 停滞 + 一点调度余量；若看门狗没生效，会一直跟到 10 秒 ctx 超时
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("正文停滞看门狗没生效，耗时 %v", d)
	}
	if res == nil || res.Thinking == "" {
		t.Errorf("思考内容要保留，便于事后判断是不是模型跑飞了: %+v", res)
	}
	if n := len(up.requests()); n != 1 {
		t.Errorf("正文停滞不自动重试（上游已计费），实际发了 %d 次请求", n)
	}
}

// 思考一段后开始出正文、正文持续增长：不能误杀。
func TestStream_NoContentStallWhenTextKeepsGrowing(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/event-stream")
		f := w.(http.Flusher)
		write := func(c string) {
			fmt.Fprintf(w, "data: %s\n\n", c)
			f.Flush()
		}
		write(thinkingChunk("先想一下"))
		time.Sleep(120 * time.Millisecond) // 思考时长接近停滞阈值的一半
		for i := 0; i < 4; i++ {
			write(chunk(fmt.Sprintf(`{"content":"第%d段"}`, i), ""))
			time.Sleep(80 * time.Millisecond)
		}
		write(chunk(`{"content":"完"}`, "stop"))
		write("[DONE]")
	})
	g := gateway(func(o *llmgateway.Options) { o.ContentStall = 300 * time.Millisecond })
	res, err := streamOnce(t, g, target(up))
	if err != nil {
		t.Fatalf("正文一直在增长就不该判停滞: %v", err)
	}
	if res.Text != "第0段第1段第2段第3段完" {
		t.Errorf("text=%q", res.Text)
	}
}

// 非流式（application/json）响应整段返回，读的过程中没有事件可重置计时：不能因为「没正文增量」被掐。
func TestStream_ContentStallSkipsNonStreamResponse(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		time.Sleep(200 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"c1","choices":[{"index":0,"message":{"content":"整段返回"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}`)
	})
	g := gateway(func(o *llmgateway.Options) { o.ContentStall = 50 * time.Millisecond })
	res, err := streamOnce(t, g, target(up))
	if err != nil {
		t.Fatalf("非流式响应不该被判正文停滞: %v", err)
	}
	if res.Text != "整段返回" {
		t.Errorf("text=%q", res.Text)
	}
}

// 模型上的 content_stall_timeout（来自后台配置）覆盖网关默认值。
func TestStream_TargetContentStallOverridesGatewayDefault(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/event-stream")
		f := w.(http.Flusher)
		for i := 0; i < 80; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			fmt.Fprintf(w, "data: %s\n\n", thinkingChunk("思考"))
			f.Flush()
			time.Sleep(30 * time.Millisecond)
		}
	})
	g := gateway() // 网关默认 3 分钟
	tg := target(up)
	tg.ContentStall = 200 * time.Millisecond
	start := time.Now()
	if _, err := streamOnce(t, g, tg); !errors.Is(err, llmgateway.ErrContentStall) {
		t.Fatalf("应返回 ErrContentStall: %v", err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("模型上的停滞阈值没生效，耗时 %v", d)
	}
}

// 上游给了 finish_reason（正文已完整），却没补 [DONE]、也不关连接：宽限一小段时间后按成功收尾，别把一次成功当成超时。
func TestStream_FinishGraceEndsWhenDoneMissing(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		sse(w, chunk(`{"content":"完整正文"}`, "stop"))
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
		}
	})
	g := gateway(func(o *llmgateway.Options) { o.FinishGrace = 100 * time.Millisecond })
	start := time.Now()
	res, err := streamOnce(t, g, target(up))
	if err != nil {
		t.Fatalf("有 finish_reason 就该按成功收尾: %v", err)
	}
	if res.Text != "完整正文" || res.FinishReason != "stop" {
		t.Errorf("res=%+v", res)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("宽限没生效，耗时 %v", d)
	}
}
