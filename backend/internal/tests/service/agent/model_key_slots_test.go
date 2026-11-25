package agent_test

import (
	"context"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/service/agent"
)

// Agent 模型也按 channels[0].key_slots 挑 Key：
// 空用渠道主 Key（历史行为）；填了就在这些槽位里轮转；白名单槽位不存在时不可用。

type slotSecrets struct {
	fakeSecrets
	slots map[string][]string
}

func (s slotSecrets) SecretSlots(_ context.Context, channel string) ([]string, error) {
	return append([]string(nil), s.slots[channel]...), nil
}

func TestPickModelKey_EmptySlotsUsesPrimary(t *testing.T) {
	secrets := slotSecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-primary"},
		slots:       map[string][]string{"ch1": {"channel:ch1", "channel:ch1:key2"}},
	}
	got, err := agent.PickModelKey(context.Background(), secrets, &provider.Snapshot{
		Channel: provider.ChannelSnapshot{Key: "ch1"},
		Model:   provider.ModelSnapshot{Key: "m1"},
	}, nil)
	if err != nil || got != "sk-primary" {
		t.Fatalf("空白名单应沿用主 Key：got=%s err=%v", got, err)
	}
}

func TestPickModelKey_RotatesWithinWhitelist(t *testing.T) {
	secrets := slotSecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-1", "channel:ch1:key2": "sk-2", "channel:ch1:key3": "sk-3"},
		slots:       map[string][]string{"ch1": {"channel:ch1", "channel:ch1:key2", "channel:ch1:key3"}},
	}
	snap := &provider.Snapshot{
		Channel: provider.ChannelSnapshot{Key: "ch1"},
		Model:   provider.ModelSnapshot{Key: "m1", KeySlots: []int{1, 3}},
	}
	cursor := &agent.KeyCursor{}
	seen := map[string]bool{}
	for i := 0; i < 4; i++ {
		got, err := agent.PickModelKey(context.Background(), secrets, snap, cursor)
		if err != nil {
			t.Fatal(err)
		}
		seen[got] = true
	}
	if !seen["sk-1"] || !seen["sk-3"] || seen["sk-2"] {
		t.Fatalf("应只在 slot 1/3 之间轮转，实际用到：%v", seen)
	}
}

func TestPickModelKey_MissingSlotsUnavailable(t *testing.T) {
	secrets := slotSecrets{
		fakeSecrets: fakeSecrets{"channel:ch1": "sk-1"},
		slots:       map[string][]string{"ch1": {"channel:ch1"}},
	}
	snap := &provider.Snapshot{
		Channel: provider.ChannelSnapshot{Key: "ch1"},
		Model:   provider.ModelSnapshot{Key: "m1", KeySlots: []int{9}},
	}
	if got, err := agent.PickModelKey(context.Background(), secrets, snap, &agent.KeyCursor{}); err == nil {
		t.Fatalf("白名单槽位都不存在应报错，实际取到 %s", got)
	}
}
