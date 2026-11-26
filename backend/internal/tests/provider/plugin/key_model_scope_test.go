package plugin_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"sync"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/plugin"
)

// scopedSecrets 模拟 Key 侧声明可用模型的宿主：allowed[name] 是这把 Key 允许的模型 key 列表，
// 空列表表示这把 Key 给所有模型用。
type scopedSecrets struct {
	mu      sync.Mutex
	keys    map[string]string
	slots   []string
	allowed map[string][]string
	used    []string
}

func (s *scopedSecrets) Get(_ context.Context, name string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.used = append(s.used, name)
	v, ok := s.keys[name]
	if !ok {
		return "", errors.New("凭证未设置")
	}
	return v, nil
}

func (s *scopedSecrets) SecretSlots(_ context.Context, _ string) ([]string, error) {
	return append([]string(nil), s.slots...), nil
}

func (s *scopedSecrets) SecretSlotsForModel(_ context.Context, _, modelKey string, _ []int) ([]string, error) {
	out := make([]string, 0, len(s.slots))
	for _, name := range s.slots {
		allowed := s.allowed[name]
		if len(allowed) == 0 || containsKey(allowed, modelKey) {
			out = append(out, name)
		}
	}
	return out, nil
}

func containsKey(keys []string, want string) bool {
	for _, k := range keys {
		if k == want {
			return true
		}
	}
	return false
}

func newScopedSecrets() *scopedSecrets {
	return &scopedSecrets{
		keys:  map[string]string{"channel:openai-main": "sk-A", "channel:openai-main:key2": "sk-B"},
		slots: []string{"channel:openai-main", "channel:openai-main:key2"},
		allowed: map[string][]string{
			"channel:openai-main":      {"model-a"},
			"channel:openai-main:key2": {"model-b"},
		},
	}
}

// Key 侧白名单：模型只用授权给自己的那把 Key。
func TestKeyModelScope_OnlyAllowedKey(t *testing.T) {
	secrets := newScopedSecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.Key = "model-b"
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
			t.Fatalf("模型 model-b 只应用 slot 2 的 Key：%v", auths)
		}
	}
}

// 没有一把 Key 授权给这个模型时显式失败，不能静默退回别的 Key。
func TestKeyModelScope_NoKeyForModel(t *testing.T) {
	secrets := newScopedSecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	srv := httptest.NewServer(&fakeNewAPI{})
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.Key = "model-c"
	if _, err := env.exec.Submit(context.Background(), snap, provider.SubmitInput{
		Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "x"},
	}); err == nil {
		t.Fatal("模型没有授权 Key 时应失败")
	}
}

// 已绑定槽位的任务即使不在白名单里也要沿用提交那把（查询/取消同 Key）。
func TestKeyModelScope_BoundSlotWins(t *testing.T) {
	secrets := newScopedSecrets()
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.Key = "model-a" // 白名单只允许 slot 1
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

// 空白名单的 Key 对所有模型可用（共用中转站场景）。
func TestKeyModelScope_SharedKey(t *testing.T) {
	secrets := newScopedSecrets()
	secrets.allowed["channel:openai-main:key2"] = nil // 这把给所有模型
	env := newOpenAIEnv(t, func(o *plugin.Options) { o.Secrets = secrets })
	var mu sync.Mutex
	var auths []string
	srv := newRecordingServer(t, &mu, &auths)
	defer srv.Close()

	// model-c 没有被任何一把 Key 专属授权，只能用空白名单的 slot2
	snap := env.snapshot(srv.URL, "", promptCaps)
	snap.Model.Key = "model-c"
	snap.Model.KeySlots = []int{2} // 旧模型侧白名单：Key 侧已有声明时忽略
	if _, err := env.exec.Submit(context.Background(), snap, provider.SubmitInput{
		Task: provider.TaskRef{ID: 70, UserID: 9}, Input: map[string]any{"prompt": "x"},
	}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(auths) != 1 || auths[0] != "Bearer sk-B" {
		t.Fatalf("共用 Key 应给未专属授权的模型可用：%v", auths)
	}
}
