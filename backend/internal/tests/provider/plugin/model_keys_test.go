package plugin_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/plugin"
)

// newRecordingServer 记录每个请求用的 Authorization，供白名单用例断言。
func newRecordingServer(t *testing.T, mu *sync.Mutex, auths *[]string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(&fakeNewAPI{handler: func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		mu.Lock()
		*auths = append(*auths, r.Header.Get("Authorization"))
		mu.Unlock()
		_, _ = w.Write([]byte(`{"status":"completed","output":[{"type":"completed","text":"ok"}]}`))
	}})
}

// 模型 key_slots：同一个渠道两把 Key，模型只挑其中一把时
//  1. 请求只能用挑中的那把（另一把权限不够就会 404）；
//  2. 并发额度按挑中的把数放大，不按渠道全部 Key 放大；
//  3. 任务绑定过槽位时仍优先用绑定那把（提交/查询/取消同 Key 的约束不变）；
//  4. 没填白名单时行为与以前完全一致（用全部 Key）。

func TestModelKeySlots_SelectsOnlyAllowedKey(t *testing.T) {
	secrets := newMultiKeySecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.KeySlots = []int{2} // 只用 slot 2，slot 1 的 Key 对这个模型没权限

	for i := 0; i < 3; i++ {
		if _, err := env.exec.Submit(context.Background(), snap, provider.SubmitInput{
			Task: provider.TaskRef{ID: uint64(1 + i), UserID: 9}, Input: map[string]any{"prompt": "x"},
		}); err != nil {
			t.Fatal(err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(auths) != 3 {
		t.Fatalf("应有 3 次请求，实际 %d", len(auths))
	}
	for _, a := range auths {
		if a != "Bearer sk-B" {
			t.Fatalf("模型只允许 slot 2，不应看到其它 Key：%v", auths)
		}
	}
}

func TestModelKeySlots_ScalesByAllowedCount(t *testing.T) {
	secrets := newMultiKeySecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	probe := &multiKeyProbe{hold: 150 * time.Millisecond}
	srv := httptest.NewServer(&fakeNewAPI{handler: probe.handler})
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Channel.RateLimit = provider.RateLimit{MaxConcurrency: 1}
	snap.Model.KeySlots = []int{2} // 渠道有 2 把，但模型只用 1 把 ⇒ 并发仍是 1

	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _ = env.exec.Submit(context.Background(), snap, provider.SubmitInput{
				Task: provider.TaskRef{ID: uint64(50 + i), UserID: 9}, Input: map[string]any{"prompt": "x"},
			})
		}(i)
	}
	wg.Wait()
	if got := probe.peak.Load(); got != 1 {
		t.Fatalf("模型只挑 1 把 Key 时并发应保持 1，实际峰值 %d", got)
	}
}

func TestModelKeySlots_BoundSlotWins(t *testing.T) {
	secrets := newMultiKeySecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.KeySlots = []int{1}

	// 任务已绑定 slot 2：即使不在模型白名单里，查询/取消也必须沿用提交那把
	if _, err := env.exec.Submit(context.Background(), snap, provider.SubmitInput{
		Task:  provider.TaskRef{ID: 60, UserID: 9, KeySlot: "channel:openai-main:key2"},
		Input: map[string]any{"prompt": "x"},
	}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(auths) != 1 || auths[0] != "Bearer sk-B" {
		t.Fatalf("已绑定槽位的任务必须沿用同一把 Key：%v", auths)
	}
}

func TestModelKeySlots_MissingSlotFallsBackToAll(t *testing.T) {
	secrets := newMultiKeySecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.KeySlots = []int{9} // 白名单里的槽位已被删

	if _, err := env.exec.Submit(context.Background(), snap, provider.SubmitInput{
		Task: provider.TaskRef{ID: 70, UserID: 9}, Input: map[string]any{"prompt": "x"},
	}); err == nil {
		t.Fatal("白名单槽位全被删时应报错，不能静默用无权 Key")
	}
}
