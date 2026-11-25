// 本文件：模型 key_slots 白名单的校验测试：空表示用渠道全部 Key，填了就按槽位挑，
// 槽位必须是正整数、不重复、不超上限，且旧配置（没有这个字段）照常通过。

package modelcfg_test

import (
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/provider/modelcfg"
)

func mcKeySlotsBody(t *testing.T, slots any) []byte {
	t.Helper()
	m := mcLoadFixture(t, "model_video.json")
	if slots == nil {
		delete(mcChannel0(m), "key_slots")
	} else {
		mcChannel0(m)["key_slots"] = slots
	}
	return mcMarshal(t, m)
}

func TestParseModel_KeySlots(t *testing.T) {
	t.Run("缺省等于全部", func(t *testing.T) {
		m, issues := modelcfg.ParseModel(mcKeySlotsBody(t, nil))
		if len(issues) > 0 || m == nil || len(m.Channels[0].KeySlots) != 0 {
			t.Fatalf("旧配置应通过且白名单为空：issues=%v cfg=%+v", mcIssueList(issues), m)
		}
	})

	t.Run("空数组等于全部", func(t *testing.T) {
		m, issues := modelcfg.ParseModel(mcKeySlotsBody(t, []any{}))
		if len(issues) > 0 || m == nil || len(m.Channels[0].KeySlots) != 0 {
			t.Fatalf("空白名单应通过：issues=%v cfg=%+v", mcIssueList(issues), m)
		}
	})

	t.Run("合法槽位", func(t *testing.T) {
		m, issues := modelcfg.ParseModel(mcKeySlotsBody(t, []any{float64(2), float64(3)}))
		if len(issues) > 0 {
			t.Fatalf("应通过：%v", mcIssueList(issues))
		}
		got := m.Channels[0].KeySlots
		if len(got) != 2 || got[0] != 2 || got[1] != 3 {
			t.Fatalf("槽位顺序应保留：%v", got)
		}
	})

	cases := []struct {
		name  string
		slots any
	}{
		{"零", []any{float64(0)}},
		{"负数", []any{float64(-1)}},
		{"小数", []any{2.5}},
		{"字符串", []any{"2"}},
		{"重复", []any{float64(2), float64(2)}},
		{"非数组", float64(2)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, issues := modelcfg.ParseModel(mcKeySlotsBody(t, tc.slots))
			if m != nil || len(issues) == 0 {
				t.Fatalf("应拒绝 %v：cfg=%+v issues=%v", tc.slots, m, mcIssueList(issues))
			}
			found := false
			for _, issue := range issues {
				if strings.HasPrefix(issue.Path, "channels[0].key_slots") {
					found = true
				}
			}
			if !found {
				t.Fatalf("Issue 路径应指向 channels[0].key_slots：%v", mcIssueList(issues))
			}
		})
	}
}

func TestJSONSchema_含KeySlots(t *testing.T) {
	var s map[string]any
	if err := json.Unmarshal(modelcfg.JSONSchema(), &s); err != nil {
		t.Fatal(err)
	}
	props := s["properties"].(map[string]any)
	item := props["channels"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)
	ks, ok := item["key_slots"].(map[string]any)
	if !ok {
		t.Fatal("channels[].key_slots 不在 Schema 里")
	}
	if ks["type"] != "array" {
		t.Fatalf("key_slots 应是数组：%v", ks)
	}
}
