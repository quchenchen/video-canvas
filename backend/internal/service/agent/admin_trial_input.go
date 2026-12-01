package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"slices"
	"strings"

	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/repository"
)

type adminTrialRequest struct {
	ModelKey string         `json:"model_key"`
	Input    map[string]any `json:"input"`
	Reason   string         `json:"reason"`
}

// toolAdminPreviewTestRun 检查当前保存的插件能否构造请求，不创建试跑任务。
func (b *AgentBridge) toolAdminPreviewTestRun(ctx context.Context, tc *toolCall) (*toolOut, error) {
	var req adminTrialRequest
	if json.Unmarshal(tc.args, &req) != nil {
		return nil, fail("需要 model_key 和 input")
	}
	s := b.d.Admin
	if s.d.TrialPreview == nil {
		return nil, fail("试跑预检暂不可用")
	}
	_, input, err := s.prepareTrialInput(ctx, tc.run.UserID, req)
	if err != nil {
		return nil, err
	}
	if _, err := s.d.TrialPreview.DryRun(ctx, tc.run.UserID, req.ModelKey, input); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fail("试跑预检未通过（未请求上游）：%s", publicAdminError(err))
	}
	return adminToolOut(map[string]any{"ok": true, "note": "已通过输入与请求构造校验，未请求上游。"})
}

// prepareTrialInput 使用现有模型能力校验规则，并只解析实际会用于试跑的素材。
func (s *AdminAssistantService) prepareTrialInput(ctx context.Context, userID uint64, req adminTrialRequest) (*modelcfg.ModelConfig, map[string]any, error) {
	// 1. 先读模型配置和校验非素材输入，避免不合法的请求展开素材查询。
	if req.ModelKey == "" || req.Input == nil {
		return nil, nil, fail("需要 model_key 和 input")
	}
	if containsAdminCredential(req.Input) {
		return nil, nil, fail("试跑 input 不能包含凭证")
	}
	body, _, _, err := s.ReadModel(ctx, req.ModelKey)
	if err != nil {
		return nil, nil, err
	}
	raw, _ := json.Marshal(body)
	cfg, issues := modelcfg.ParseModel(raw)
	if cfg == nil || len(issues) > 0 {
		return nil, nil, fail("模型配置尚未通过校验")
	}
	input, err := s.resolveTrialInput(ctx, userID, cfg, req.Input)
	return cfg, input, err
}

// resolveTrialInput 保持素材顺序和原有 ID 兼容性，只将试跑用到的链接替换成实际素材 ID。
func (s *AdminAssistantService) resolveTrialInput(ctx context.Context, userID uint64, cfg *modelcfg.ModelConfig, raw map[string]any) (map[string]any, error) {
	// 1. 先校验方式、参数及素材数量，过滤当前方式不会传给插件的素材。
	refs := trialLinkSlots(raw)
	input, issues := modelcfg.ValidateInput(cfg.Kind, cfg.Capabilities, raw)
	if len(issues) > 0 {
		return nil, fail("试跑输入未通过校验：%s", modelcfg.JoinFieldErrors(issues))
	}
	// 2. 按原下标替换链接，防止首尾帧或多张参考图的顺序变化。
	for _, media := range modelcfg.MediaKinds {
		ids, _ := input[media.Key].([]uint64)
		links := refs[media.Key]
		for i := range ids {
			if link, ok := links[i]; ok {
				id, err := s.resolveTrialLink(ctx, userID, media.Key, media.Kind, link)
				if err != nil {
					return nil, err
				}
				ids[i] = id
			}
		}
	}
	return input, nil
}

// trialLinkSlots 用临时值让通用校验器校验素材数量并按方式过滤，返回每个链接的原始下标。
// 临时值只存在于校验过程，保留下来的槽位在进入预览或审批前必须换成实际素材 ID。
func trialLinkSlots(input map[string]any) map[string]map[int]string {
	slots := make(map[string]map[int]string)
	for _, media := range modelcfg.MediaKinds {
		items, _ := input[media.Key].([]any)
		var copied []any
		for i, item := range items {
			link, _ := item.(string)
			link = strings.TrimSpace(link)
			if !strings.HasPrefix(link, "/") && !strings.Contains(link, "://") {
				continue
			}
			if copied == nil {
				copied = slices.Clone(items)
				slots[media.Key] = make(map[int]string)
			}
			copied[i] = uint64(1)
			slots[media.Key][i] = link
		}
		if copied != nil {
			input[media.Key] = copied
		}
	}
	return slots
}

// resolveTrialLink 只用链接中的平台对象路径查库，不访问链接。归属和类型都必须匹配。
func (s *AdminAssistantService) resolveTrialLink(ctx context.Context, userID uint64, field, kind, link string) (uint64, error) {
	u, err := url.Parse(link)
	if err != nil || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
		(u.IsAbs() && (u.Scheme != "https" && u.Scheme != "http" || u.Hostname() == "")) ||
		(!u.IsAbs() && u.Host != "") {
		return 0, fail("%s 请使用原始平台素材链接（/files/…）或素材 ID", field)
	}
	key, ok := strings.CutPrefix(u.Path, "/files/")
	if !ok || key == "" || len(key) > 512 || path.Clean("/"+key) != "/"+key {
		return 0, fail("%s 请使用原始平台素材链接（/files/…）或素材 ID", field)
	}
	if s.d.TrialAssets == nil {
		return 0, fail("当前试跑入口无法解析平台素材链接")
	}
	asset, err := s.d.TrialAssets.GetOwnedByStorageKey(ctx, userID, key)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return 0, err
	}
	if asset == nil || asset.Kind != kind {
		names := map[string]string{"image": "图片", "video": "视频", "audio": "音频"}
		return 0, fail("%s 找不到可用的%s，请使用当前账号上传或生成的素材", field, names[kind])
	}
	return asset.ID, nil
}
