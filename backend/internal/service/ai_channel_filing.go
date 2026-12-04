package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
)

// 虚拟人像库配置的长度限制。
const (
	filingGroupIDMaxLen     = 128
	filingProjectNameMaxLen = 64
)

// ChannelFilingView 是渠道的虚拟人像库配置视图。AK/SK 只写不读：只告诉调用方有没有设置。
type ChannelFilingView struct {
	Enabled      bool   `json:"enabled"`
	GroupID      string `json:"group_id"`
	ProjectName  string `json:"project_name"`
	Site         string `json:"site"` // 由 base_url 推断的站点：cn-beijing / ap-southeast-1
	AccessKeySet bool   `json:"access_key_set"`
	SecretKeySet bool   `json:"secret_key_set"`
}

// decodeFiling 解析渠道的虚拟人像库配置；正文损坏或为空按未启用处理，不让一行坏数据拖垮列表。
func decodeFiling(raw model.JSONText) model.ChannelFiling {
	var f model.ChannelFiling
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &f)
	}
	return f
}

// filingView 组装渠道的虚拟人像库视图。
func (s *AIChannelService) filingView(ctx context.Context, ch *model.AIChannel) (ChannelFilingView, error) {
	f := decodeFiling(ch.FilingJSON)
	akSet, err := s.secrets.SecretIsSet(ctx, model.ChannelFilingAccessKeyName(ch.Key))
	if err != nil {
		return ChannelFilingView{}, err
	}
	skSet, err := s.secrets.SecretIsSet(ctx, model.ChannelFilingSecretKeyName(ch.Key))
	if err != nil {
		return ChannelFilingView{}, err
	}
	return ChannelFilingView{
		Enabled: f.Enabled, GroupID: f.GroupID, ProjectName: f.ProjectName, Site: provider.FilingSiteFor(ch.BaseURL).Name,
		AccessKeySet: akSet, SecretKeySet: skSet,
	}, nil
}

// applyFiling 校验并套用虚拟人像库配置，返回校验问题；查库失败才返回 error。
// 启用时要求使用方舟或 BytePlus 官方地址。
func (s *AIChannelService) applyFiling(_ context.Context, next *model.AIChannel, in model.ChannelFiling) ([]string, error) {
	f := model.ChannelFiling{
		Enabled: in.Enabled, GroupID: strings.TrimSpace(in.GroupID), ProjectName: strings.TrimSpace(in.ProjectName),
	}
	var problems []string
	if utf8.RuneCountInString(f.GroupID) > filingGroupIDMaxLen || utf8.RuneCountInString(f.ProjectName) > filingProjectNameMaxLen {
		problems = append(problems, "虚拟人像库的素材组 ID 不超过 128 字、项目名不超过 64 字")
	}
	if f.Enabled && !provider.IsOfficialFilingHost(next.BaseURL) {
		problems = append(problems, "虚拟人像库只支持方舟 / BytePlus 官方渠道（Base URL 为 ark.cn-beijing.volces.com 或 ark.ap-southeast.bytepluses.com）")
	}
	raw, err := json.Marshal(f)
	if err != nil {
		return nil, err
	}
	next.FilingJSON = model.JSONText(raw)
	return problems, nil
}

// UseFilingGroups 注入方舟素材组目录和创建器，供管理员显式初始化 AIGC 素材组。
func (s *AIChannelService) UseFilingGroups(catalog FilingGroupCatalog, creator provider.FilingGroupCreator) {
	s.filing = catalog
	s.filingCreator = creator
}

// SetFilingSecret 设置渠道虚拟人像库的 Access Key 与 Secret Key（火山引擎 / BytePlus IAM 凭证，存 ai_secrets），只写。
// 两项必须一起填：方舟签名同时要用到它们。审计只记谁改了哪个渠道，不含值。
func (s *AIChannelService) SetFilingSecret(ctx context.Context, actorID uint64, key, accessKey, secretKey string) error {
	// 1. 渠道必须存在：否则会写出没有主人的凭证
	if _, err := s.load(ctx, key); err != nil {
		return err
	}
	// 2. 两项都要有值（凭证服务也会去首尾空白，这里先拦下“只填一项”）
	if strings.TrimSpace(accessKey) == "" || strings.TrimSpace(secretKey) == "" {
		return errcode.ErrInvalidParams.WithMsg("Access Key 和 Secret Key 都要填写")
	}
	// 3. 加密入库
	if err := s.secrets.SetSecret(ctx, model.ChannelFilingAccessKeyName(key), accessKey, actorID); err != nil {
		return err
	}
	if err := s.secrets.SetSecret(ctx, model.ChannelFilingSecretKeyName(key), secretKey, actorID); err != nil {
		return err
	}
	// 4. 审计：detail 故意为空
	aiAudit(ctx, s.audit, actorID, model.AuditChannelFilingSecret, model.AuditTargetChannel, key, nil)
	return nil
}

// FilingTarget 返回第一个可用备案渠道，供旧调用方使用。
func (s *AIChannelService) FilingTarget(ctx context.Context) (*provider.FilingTarget, error) {
	targets, err := s.FilingTargets(ctx, "")
	if err != nil || len(targets) == 0 {
		return nil, err
	}
	return &targets[0], nil
}

// FilingTargets 按渠道键加载可备案目标。空键返回所有已配置渠道。
func (s *AIChannelService) FilingTargets(ctx context.Context, key string) ([]provider.FilingTarget, error) {
	channels, err := s.repo.ListChannels(ctx)
	if err != nil {
		return nil, err
	}
	var targets []provider.FilingTarget
	for _, channel := range channels {
		if key != "" && channel.Key != key {
			continue
		}
		target, err := s.loadFilingTarget(ctx, channel)
		if err != nil {
			return nil, err
		}
		if target != nil {
			targets = append(targets, *target)
		}
	}
	return targets, nil
}

func (s *AIChannelService) loadFilingTarget(ctx context.Context, channel model.AIChannel) (*provider.FilingTarget, error) {
	f := decodeFiling(channel.FilingJSON)
	if !f.Enabled || f.GroupID == "" || !provider.IsOfficialFilingHost(channel.BaseURL) {
		return nil, nil
	}
	ak, err := s.secretOrEmpty(ctx, model.ChannelFilingAccessKeyName(channel.Key))
	if err != nil || ak == "" {
		return nil, err
	}
	sk, err := s.secretOrEmpty(ctx, model.ChannelFilingSecretKeyName(channel.Key))
	if err != nil || sk == "" {
		return nil, err
	}
	return &provider.FilingTarget{ChannelKey: channel.Key, BaseURL: channel.BaseURL, GroupID: f.GroupID,
		ProjectName: f.ProjectName, AccessKey: ak, SecretKey: sk}, nil
}

// secretOrEmpty 读凭证明文，没设置返回空串。服务端没配主密钥时同样按没设置处理：
// 那样根本存不进凭证，真人库应提示“未配置”，而不是让列表整个报错。
func (s *AIChannelService) secretOrEmpty(ctx context.Context, name string) (string, error) {
	v, err := s.secrets.Get(ctx, name)
	if errors.Is(err, ErrAISecretNotSet) || errors.Is(err, ErrAISecretKeyMissing) {
		return "", nil
	}
	return v, err
}
