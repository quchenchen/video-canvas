package agent

import (
	"context"
	"fmt"
	"sync/atomic"

	"video-canvas/internal/model"
	"video-canvas/internal/provider"
)

// KeyCursor 是 Agent 侧的模型 Key 轮转游标。一个 AgentBridge 一个，按进程计；
// 与生成链路的 plugin keyPool 彼此独立，Agent 的冷却与重试由 llmgateway 自己负责。
type KeyCursor struct {
	next atomic.Uint64
}

// PickModelKey 按「这把 Key 允许哪些模型」从渠道的 Key 里挑一把明文，供 Agent 的 Bearer 请求使用。
//
// 真源在 Key 侧的 allowed_model_keys：空 = 所有模型；非空 = 只有列出的模型能轮到。
// 只有渠道没有任何一把 Key 声明过白名单时，才回落到旧模型侧 key_slots（存量配置兼容）。
// 没有实现 ModelSecretSlotResolver 时退回渠道全部 Key（老宿主行为不变）。
// cursor 为 nil 时退化为取第一把（用于不需轮转的一次性调用）。
func PickModelKey(ctx context.Context, secrets provider.SecretResolver, snap *provider.Snapshot, cursor *KeyCursor) (string, error) {
	channel := snap.Channel.Key
	modelKey, legacySlots := snap.Model.Key, snap.Model.KeySlots
	names, err := modelKeyNames(ctx, secrets, channel, modelKey, legacySlots)
	if err != nil {
		return "", err
	}
	idx := 0
	if cursor != nil && len(names) > 1 {
		idx = int((cursor.next.Add(1) - 1) % uint64(len(names)))
	}
	return secrets.Get(ctx, names[idx])
}

// modelKeyNames 解析模型可用的凭证名，与生成链路共用同一套 Key 侧白名单语义。
func modelKeyNames(ctx context.Context, secrets provider.SecretResolver, channel, modelKey string, legacySlots []int) ([]string, error) {
	if resolver, ok := secrets.(provider.ModelSecretSlotResolver); ok {
		names, err := resolver.SecretSlotsForModel(ctx, channel, modelKey, legacySlots)
		if err != nil {
			return nil, fmt.Errorf("读取渠道 %s 的 Key 列表失败：%w", channel, err)
		}
		if len(names) > 0 {
			return names, nil
		}
		return nil, fmt.Errorf("模型 %s 在渠道 %s 没有可用的 Key（Key 侧白名单未包含这个模型）", modelKey, channel)
	}
	// 老宿主：沿用渠道全部 Key 与旧模型侧槽位白名单
	names := []string{model.ChannelSecretName(channel)}
	if lister, ok := secrets.(provider.SecretSlotResolver); ok {
		var err error
		names, err = lister.SecretSlots(ctx, channel)
		if err != nil {
			return nil, fmt.Errorf("读取渠道 %s 的 Key 列表失败：%w", channel, err)
		}
	}
	if len(legacySlots) == 0 {
		return names, nil
	}
	allowed := make(map[string]bool, len(legacySlots))
	for _, slot := range legacySlots {
		allowed[model.ChannelKeySecretName(channel, slot)] = true
	}
	filtered := make([]string, 0, len(legacySlots))
	for _, name := range names {
		if allowed[name] {
			filtered = append(filtered, name)
		}
	}
	if len(filtered) == 0 {
		return nil, fmt.Errorf("模型 %s 指定的 Key 槽位在渠道 %s 都不存在了", modelKey, channel)
	}
	return filtered, nil
}
