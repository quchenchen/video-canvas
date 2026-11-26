package agent_test

import (
	"context"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/service/agent"
)

// agentKeySecrets 实现 ModelSecretSlotResolver：每把 Key 声明可用模型，空列表 = 所有模型。
type agentKeySecrets struct {
	fakeSecrets
	allowed map[string][]string
}

func (s agentKeySecrets) SecretSlots(_ context.Context, channel string) ([]string, error) {
	return []string{"channel:" + channel, "channel:" + channel + ":key2"}, nil
}

func (s agentKeySecrets) SecretSlotsForModel(_ context.Context, channel, modelKey string, _ []int) ([]string, error) {
	all, _ := s.SecretSlots(context.Background(), channel)
	out := make([]string, 0, len(all))
	for _, name := range all {
		allowed := s.allowed[name]
		if len(allowed) == 0 {
			out = append(out, name)
			continue
		}
		for _, k := range allowed {
			if k == modelKey {
				out = append(out, name)
				break
			}
		}
	}
	return out, nil
}

func agentSnap(modelKey string) *provider.Snapshot {
	return &provider.Snapshot{
		Channel: provider.ChannelSnapshot{Key: "ch1"},
		Model:   provider.ModelSnapshot{Key: modelKey},
	}
}

func TestPickModelKey_KeySideWhitelist(t *testing.T) {
	secrets := agentKeySecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-1", "channel:ch1:key2": "sk-2"},
		allowed: map[string][]string{
			"channel:ch1":      {"model-a"},
			"channel:ch1:key2": {"model-b"},
		},
	}
	got, err := agent.PickModelKey(context.Background(), secrets, agentSnap("model-b"), nil)
	if err != nil || got != "sk-2" {
		t.Fatalf("应只用授权给 model-b 的 Key：got=%s err=%v", got, err)
	}
}

func TestPickModelKey_KeySideNoKeyForModel(t *testing.T) {
	secrets := agentKeySecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-1"},
		allowed: map[string][]string{
			"channel:ch1": {"model-a"},
		},
	}
	if _, err := agent.PickModelKey(context.Background(), secrets, agentSnap("model-c"), nil); err == nil {
		t.Fatal("模型没有授权 Key 时应报错")
	}
}

func TestPickModelKey_SharedKeyRotates(t *testing.T) {
	secrets := agentKeySecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-1", "channel:ch1:key2": "sk-2"},
		allowed:     map[string][]string{"channel:ch1": {"model-a"}}, // key2 空 = 所有模型
	}
	cursor := &agent.KeyCursor{}
	seen := map[string]bool{}
	for i := 0; i < 4; i++ {
		got, err := agent.PickModelKey(context.Background(), secrets, agentSnap("model-c"), cursor)
		if err != nil {
			t.Fatal(err)
		}
		seen[got] = true
	}
	if !seen["sk-2"] || seen["sk-1"] {
		t.Fatalf("共用 Key 场景应只用未限制的那把：%v", seen)
	}
}
