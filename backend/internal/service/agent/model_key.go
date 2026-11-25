package agent

import (
	"context"
	"errors"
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

// PickModelKey 按模型 channels[0].key_slots 从渠道的 Key 里挑一把明文，供 Agent 的 Bearer 请求使用。
//
// 白名单为空：沿用历史主 Key（channel:<渠道 key>），没有 SecretSlotResolver 时也走这条。
// 白名单非空：取渠道启用 Key 与白名单的交集，按游标轮转；一把都不存在时报错，不能静默用没权限的 Key。
// cursor 为 nil 时退化为取第一把（用于不需轮转的一次性调用）。
func PickModelKey(ctx context.Context, secrets provider.SecretResolver, snap *provider.Snapshot, cursor *KeyCursor) (string, error) {
	channel := snap.Channel.Key
	slots := snap.Model.KeySlots
	if len(slots) == 0 {
		return secrets.Get(ctx, model.ChannelSecretName(channel))
	}
	lister, ok := secrets.(provider.SecretSlotResolver)
	if !ok {
		return "", errors.New("凭证解析器不支持按槽位选 Key")
	}
	available, err := lister.SecretSlots(ctx, channel)
	if err != nil {
		return "", fmt.Errorf("读取渠道 %s 的 Key 列表失败：%w", channel, err)
	}
	allowed := make(map[string]bool, len(slots))
	for _, slot := range slots {
		allowed[model.ChannelKeySecretName(channel, slot)] = true
	}
	names := make([]string, 0, len(slots))
	for _, name := range available {
		if allowed[name] {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return "", fmt.Errorf("模型 %s 指定的 Key 槽位在渠道 %s 都不存在了", snap.Model.Key, channel)
	}
	idx := 0
	if cursor != nil {
		idx = int((cursor.next.Add(1) - 1) % uint64(len(names)))
	}
	return secrets.Get(ctx, names[idx])
}
