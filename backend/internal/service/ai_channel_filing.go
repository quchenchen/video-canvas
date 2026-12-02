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
	"video-canvas/internal/repository"
)

// 虚拟人像库配置的长度限制。
const (
	filingGroupIDMaxLen     = 128
	filingProjectNameMaxLen = 64
)

// FilingGroupCreator 调方舟 CreateAssetGroup 创建一个素材组，返回方舟生成的 GroupId（真实实现是 provider/arkasset.Client）。
// GroupId 只能由接口产生，不能手填常量；渠道启用后第一次需要素材组时由这里自动创建并写回渠道配置。
type FilingGroupCreator interface {
	CreateAssetGroup(ctx context.Context, t provider.FilingTarget) (string, error)
}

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
// 启用时渠道必须是方舟 / BytePlus 官方地址。多个渠道可以同时启用：方舟与 BytePlus 是两个账号，
// 同一张真人照片要在两边分别备案，模型切到哪条渠道就用哪边的 asset://，不必互相顶掉。
// GroupId 不从这里接收：它由方舟 CreateAssetGroup 产生（见 ensureFilingGroup），保存配置时只沿用已生成的值；
// 项目名变了旧素材组就属于旧项目，清空 GroupId 让下次按新项目重建，保证素材组 / 素材 / 视频生成 Key 三处项目一致。
func (s *AIChannelService) applyFiling(ctx context.Context, next *model.AIChannel, in model.ChannelFiling) ([]string, error) {
	existing := decodeFiling(next.FilingJSON)
	f := model.ChannelFiling{
		Enabled: in.Enabled, GroupID: existing.GroupID, ProjectName: strings.TrimSpace(in.ProjectName),
	}
	if filingProjectOrDefault(f.ProjectName) != filingProjectOrDefault(existing.ProjectName) {
		f.GroupID = ""
	}
	var problems []string
	if utf8.RuneCountInString(f.ProjectName) > filingProjectNameMaxLen {
		problems = append(problems, "虚拟人像库的项目名不超过 64 字")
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

// FilingChannels 返回当前可备案的渠道（启用了虚拟人像库且 AK/SK 配齐），按渠道顺序。
// 只读配置、不建素材组也不解密凭证以外的内容，供真人库显示「可提交到哪些渠道」；
// 没有这样的渠道返回空切片（真人库据此提示“管理员尚未配置”）。
func (s *AIChannelService) FilingChannels(ctx context.Context) ([]model.FilingChannelView, error) {
	chans, err := s.repo.ListChannels(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]model.FilingChannelView, 0, len(chans))
	for i := range chans {
		if !decodeFiling(chans[i].FilingJSON).Enabled {
			continue
		}
		ok, err := s.filingKeysSet(ctx, chans[i].Key)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		site := provider.FilingSiteFor(chans[i].BaseURL).Name
		out = append(out, model.FilingChannelView{
			Key: chans[i].Key, Name: chans[i].Name, Site: site, SiteLabel: provider.FilingSiteShortLabel(site),
		})
	}
	return out, nil
}

// filingKeysSet 判断渠道虚拟人像库的 AK/SK 是否都已设置。
func (s *AIChannelService) filingKeysSet(ctx context.Context, key string) (bool, error) {
	ak, err := s.secretOrEmpty(ctx, model.ChannelFilingAccessKeyName(key))
	if err != nil {
		return false, err
	}
	sk, err := s.secretOrEmpty(ctx, model.ChannelFilingSecretKeyName(key))
	if err != nil {
		return false, err
	}
	return ak != "" && sk != "", nil
}

// FilingTargets 返回全部可用的备案目标（每个启用且凭证齐全的渠道一个），按渠道顺序。
// 真人库的每张图会对这些渠道分别备案：模型切到哪条渠道，就用那条渠道上的素材。
// 某个渠道的素材组还没建时在这里补建（GroupId 只能由方舟 CreateAssetGroup 产生，不能用常量顶替），
// 建好即写回渠道配置，后续直接复用。
func (s *AIChannelService) FilingTargets(ctx context.Context) ([]provider.FilingTarget, error) {
	chans, err := s.repo.ListChannels(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]provider.FilingTarget, 0, len(chans))
	for i := range chans {
		target, err := s.filingTargetOf(ctx, &chans[i])
		if err != nil {
			return nil, err
		}
		if target != nil {
			out = append(out, *target)
		}
	}
	return out, nil
}

// FilingTarget 返回指定渠道的备案目标；渠道没启用、凭证没配齐或已被删除时返回 nil, nil。
// 刷新审核状态、删除素材、补交单个渠道的备案都按渠道取目标。
func (s *AIChannelService) FilingTarget(ctx context.Context, channelKey string) (*provider.FilingTarget, error) {
	ch, err := s.repo.GetChannel(ctx, channelKey)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	return s.filingTargetOf(ctx, ch)
}

// filingTargetOf 把一个渠道组装成备案目标：没启用或凭证不齐返回 nil；素材组缺失时补建并写回。
// 凭证明文只用于签名，调用方不得写进日志或响应。
func (s *AIChannelService) filingTargetOf(ctx context.Context, ch *model.AIChannel) (*provider.FilingTarget, error) {
	f := decodeFiling(ch.FilingJSON)
	if !f.Enabled {
		return nil, nil
	}
	ak, err := s.secretOrEmpty(ctx, model.ChannelFilingAccessKeyName(ch.Key))
	if err != nil {
		return nil, err
	}
	sk, err := s.secretOrEmpty(ctx, model.ChannelFilingSecretKeyName(ch.Key))
	if err != nil {
		return nil, err
	}
	if ak == "" || sk == "" {
		return nil, nil
	}
	target := &provider.FilingTarget{
		ChannelKey: ch.Key, BaseURL: ch.BaseURL, GroupID: f.GroupID, ProjectName: f.ProjectName,
		AccessKey: ak, SecretKey: sk,
	}
	if err := s.ensureFilingGroup(ctx, target); err != nil {
		return nil, err
	}
	return target, nil
}

// ensureFilingGroup 保证 target.GroupID 有值：已有就直接用，没有就调方舟 CreateAssetGroup 建一个并写回渠道配置。
// 加锁后二次读库，避免并发请求各自建组；写回失败按错误返回，避免下次又建一个组。
func (s *AIChannelService) ensureFilingGroup(ctx context.Context, target *provider.FilingTarget) error {
	if target.GroupID != "" {
		return nil
	}
	if s.filingGroups == nil {
		return errcode.ErrFilingNotConfigured.WithMsg("素材组创建器未配置")
	}
	s.filingMu.Lock()
	defer s.filingMu.Unlock()
	// 拿锁后重新读渠道：等锁期间可能已有请求建好并写回
	ch, err := s.repo.GetChannel(ctx, target.ChannelKey)
	if errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrFilingNotConfigured.WithMsg("渠道已被删除")
	} else if err != nil {
		return err
	}
	f := decodeFiling(ch.FilingJSON)
	if f.GroupID != "" {
		target.GroupID = f.GroupID
		return nil
	}
	id, err := s.filingGroups.CreateAssetGroup(ctx, *target)
	if err != nil {
		return filingUpstreamErr(err)
	}
	if id == "" || utf8.RuneCountInString(id) > filingGroupIDMaxLen {
		return errcode.ErrFilingUpstream.WithMsg("方舟返回的素材组 ID 不合法")
	}
	f.GroupID = id
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	ch.FilingJSON = model.JSONText(raw)
	if err := s.repo.UpdateChannel(ctx, ch); errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrFilingNotConfigured.WithMsg("渠道已被删除")
	} else if err != nil {
		return err
	}
	target.GroupID = id
	return nil
}

// filingErrText 给终端用户看的备案失败原因（显示在图片卡片上，长期留存）。
// 权限类换成可行动的短提示：让用户知道该找管理员授权，而不是反复点重试；
// 其余一律用固定文案 —— 上游原文里有账号和内部字段名，不适合挂在卡片上，完整错误另有日志。
func filingErrText(err error) string {
	if filingIsDenied(err) {
		return "备案渠道凭证权限不足，请联系管理员在火山引擎 / BytePlus 的 IAM 授予素材库权限后重试"
	}
	return filingSubmitFailedMsg
}

// filingIsDenied 判断是不是凭证权限 / 鉴权类错误，这类错误不该让人重试。
func filingIsDenied(err error) bool {
	msg := strings.ToLower(err.Error())
	for _, s := range []string{"accessdenied", "not authorized", "unauthorized", "invalidaccesskey", "signaturedoesnotmatch"} {
		if strings.Contains(msg, s) {
			return true
		}
	}
	return false
}

// filingUpstreamErr 把素材库接口的错误翻成业务错误，附带原文 —— 这条只出现在一次性响应里，
// 管理员能直接拿去见方舟控制台排查。不这么做的话，上游 403 会一路冒成 500「服务内部错误」。
func filingUpstreamErr(err error) error {
	detail := clipRunes(err.Error(), 160)
	if filingIsDenied(err) {
		return errcode.ErrFilingDenied.WithMsg(
			"渠道凭证没有素材库权限，请在火山引擎 / BytePlus 的 IAM 给该子账号授予 ark:CreateAssetGroup、ark:CreateAsset 后重试。上游返回：" + detail)
	}
	return errcode.ErrFilingUpstream.WithMsg("素材库接口调用失败：" + detail)
}

// filingProjectOrDefault 归一化项目名：空串与 default 等价，都是方舟的默认项目。
func filingProjectOrDefault(name string) string {
	if strings.TrimSpace(name) == "" {
		return "default"
	}
	return strings.TrimSpace(name)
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
