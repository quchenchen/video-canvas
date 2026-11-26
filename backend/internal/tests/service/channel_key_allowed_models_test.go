package service_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/service"
)

// Key 侧声明可用模型：写入 / 回显 / 非法 key 拒绝 / 运行时按模型过滤。

func TestChannelKey_AllowedModelsRoundTrip(t *testing.T) {
	ctx := context.Background()
	e := newKeyEnv(t)

	k1, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{
		Value: "sk-aaaa1111", AllowedModelKeys: []string{"model-a", " model-b ", "model-a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(k1.AllowedModelKeys, []string{"model-a", "model-b"}) {
		t.Fatalf("新增应去重去空白：%v", k1.AllowedModelKeys)
	}
	k2, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{Value: "sk-bbbb2222"})
	if err != nil {
		t.Fatal(err)
	}
	if len(k2.AllowedModelKeys) != 0 {
		t.Fatalf("不填白名单应为空（= 所有模型）：%v", k2.AllowedModelKeys)
	}

	list, err := e.svc.ListKeys(ctx, "main")
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || !reflect.DeepEqual(list[0].AllowedModelKeys, []string{"model-a", "model-b"}) {
		t.Fatalf("列表应回显白名单：%+v", list)
	}

	// 改写白名单
	cleared := []string{}
	updated, err := e.svc.UpdateKey(ctx, 7, "main", k1.Slot, nil, nil, &cleared)
	if err != nil {
		t.Fatal(err)
	}
	if len(updated.AllowedModelKeys) != 0 {
		t.Fatalf("空数组应清空白名单：%v", updated.AllowedModelKeys)
	}
	set := []string{"model-c"}
	updated, err = e.svc.UpdateKey(ctx, 7, "main", k1.Slot, nil, nil, &set)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(updated.AllowedModelKeys, set) {
		t.Fatalf("更新白名单失败：%v", updated.AllowedModelKeys)
	}
}

func TestChannelKey_AllowedModelsRejectsBadKey(t *testing.T) {
	ctx := context.Background()
	e := newKeyEnv(t)
	for _, bad := range []string{"bad key", "key/with/slash", strings.Repeat("a", 200)} {
		if _, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{
			Value: "sk-aaaa1111", AllowedModelKeys: []string{bad},
		}); err == nil {
			t.Fatalf("非法模型 key %q 应被拒绝", bad)
		}
	}
}

func TestSecretSlotsForModel_FiltersByKeyDeclaration(t *testing.T) {
	ctx := context.Background()
	e := newKeyEnv(t)

	k1, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{
		Value: "sk-aaaa1111", AllowedModelKeys: []string{"model-a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	k2, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{
		Value: "sk-bbbb2222", AllowedModelKeys: []string{"model-b"},
	})
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		model string
		want  []string
	}{
		{"model-a", []string{model.ChannelKeySecretName("main", k1.Slot)}},
		{"model-b", []string{model.ChannelKeySecretName("main", k2.Slot)}},
		{"model-c", nil},
	}
	for _, tc := range cases {
		got, err := e.cfg.SecretSlotsForModel(ctx, "main", tc.model, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != len(tc.want) || (len(tc.want) > 0 && got[0] != tc.want[0]) {
			t.Fatalf("模型 %s：want %v got %v", tc.model, tc.want, got)
		}
	}
}

func TestSecretSlotsForModel_SharedAndLegacyFallback(t *testing.T) {
	ctx := context.Background()
	e := newKeyEnv(t)

	k1, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{Value: "sk-aaaa1111"})
	if err != nil {
		t.Fatal(err)
	}
	k2, err := e.svc.AddKey(ctx, 7, "main", service.ChannelKeyInput{Value: "sk-bbbb2222"})
	if err != nil {
		t.Fatal(err)
	}

	// 没有任何 Key 声明白名单 → 旧模型侧 key_slots 生效
	got, err := e.cfg.SecretSlotsForModel(ctx, "main", "model-a", []int{k2.Slot})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0] != model.ChannelKeySecretName("main", k2.Slot) {
		t.Fatalf("旧白名单应生效：%v", got)
	}

	// 只要有一把 Key 声明白名单，Key 侧就是唯一真源，旧 key_slots 被忽略：
	// k1 授权 model-a、k2 空白（所有模型）⇒ model-a 两把都能用，而不是旧白名单指定的只有 k2。
	set := []string{"model-a"}
	if _, err := e.svc.UpdateKey(ctx, 7, "main", k1.Slot, nil, nil, &set); err != nil {
		t.Fatal(err)
	}
	got, err = e.cfg.SecretSlotsForModel(ctx, "main", "model-a", []int{k2.Slot})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{model.ChannelKeySecretName("main", k1.Slot), model.ChannelKeySecretName("main", k2.Slot)}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Key 侧白名单应覆盖旧 key_slots：want %v got %v", want, got)
	}
}
