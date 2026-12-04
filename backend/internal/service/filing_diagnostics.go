package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
)

// FilingGroupReader 是方舟素材组的只读接口。
type FilingGroupReader interface {
	GetAssetGroup(context.Context, provider.FilingTarget) (provider.FilingGroup, error)
}

// FilingGroupCatalog 支持查询具体素材组和分页列组。
type FilingGroupCatalog interface {
	FilingGroupReader
	ListAssetGroups(context.Context, provider.FilingTarget, string, string) (provider.FilingGroupPage, error)
}

// FilingGroupListInput 是素材组选取表单中的查询条件。
type FilingGroupListInput struct {
	BaseURL     string `json:"base_url" binding:"required,max=512"`
	ProjectName string `json:"project_name" binding:"max=64"`
	GroupType   string `json:"group_type" binding:"required"`
	NextToken   string `json:"next_token" binding:"max=8192"`
	AccessKey   string `json:"access_key" binding:"max=4096"`
	SecretKey   string `json:"secret_key" binding:"max=4096"`
}

// FilingGroupListResult 返回素材组列表或查询诊断。
type FilingGroupListResult struct {
	provider.FilingGroupPage
	Diagnostic *model.FilingDiagnostic `json:"diagnostic,omitempty"`
}

// ListFilingGroups 用草稿或保存的凭证查询素材组。
func (s *AIChannelService) ListFilingGroups(ctx context.Context, reader FilingGroupCatalog, key string, input FilingGroupListInput) (*FilingGroupListResult, error) {
	if reader == nil {
		return nil, errcode.ErrFilingUpstream
	}
	if input.GroupType != "AIGC" && input.GroupType != "LivenessFace" {
		return nil, errcode.ErrInvalidParams.WithMsg("请选择虚拟人像组或活体真人组")
	}
	target, err := s.filingDraftTarget(ctx, key, FilingTestInput{
		BaseURL: input.BaseURL, ProjectName: input.ProjectName, AccessKey: input.AccessKey, SecretKey: input.SecretKey,
	})
	if err != nil {
		return nil, err
	}
	page, err := reader.ListAssetGroups(ctx, target, input.GroupType, input.NextToken)
	if err != nil {
		diagnostic := filingDiagnostic(err, "查询素材组列表失败，请核对项目名和 IAM 列表权限")
		var upstream *provider.FilingError
		if errors.As(err, &upstream) && (upstream.HTTP == 403 || strings.Contains(upstream.Code, "AccessDenied")) {
			diagnostic.Message = "请检查 IAM 的 ListAssetGroups 权限。已有素材组 ID 时，可在高级设置中填写并测试"
		}
		return &FilingGroupListResult{FilingGroupPage: provider.FilingGroupPage{Items: []provider.FilingGroup{}}, Diagnostic: diagnostic}, nil
	}
	return &FilingGroupListResult{FilingGroupPage: page}, nil
}

// FilingTestInput 是未保存的渠道素材组配置。
type FilingTestInput struct {
	BaseURL     string `json:"base_url" binding:"required,max=512"`
	GroupID     string `json:"group_id" binding:"required,max=128"`
	ProjectName string `json:"project_name" binding:"max=64"`
	AccessKey   string `json:"access_key" binding:"max=4096"`
	SecretKey   string `json:"secret_key" binding:"max=4096"`
}

// FilingTestResult 返回可查询的素材组或可展示的诊断。
type FilingTestResult struct {
	Site       string                  `json:"site"`
	Group      *provider.FilingGroup   `json:"group,omitempty"`
	Diagnostic *model.FilingDiagnostic `json:"diagnostic,omitempty"`
}

// TestFiling 查询方舟素材组，不保存草稿配置。
func (s *AIChannelService) TestFiling(ctx context.Context, reader FilingGroupReader, key string, input FilingTestInput) (*FilingTestResult, error) {
	if reader == nil {
		return nil, errcode.ErrFilingUpstream
	}
	if strings.TrimSpace(input.GroupID) == "" {
		return nil, errcode.ErrInvalidParams.WithMsg("请选择素材组或填写素材组 ID")
	}
	target, err := s.filingDraftTarget(ctx, key, input)
	if err != nil {
		return nil, err
	}
	view := &FilingTestResult{Site: provider.FilingSiteFor(target.BaseURL).Name}
	group, err := reader.GetAssetGroup(ctx, target)
	if err != nil {
		view.Diagnostic = filingDiagnostic(err, "查询素材组失败，请检查项目名、素材组 ID 和 IAM 权限")
		return view, nil
	}
	view.Group = &group
	return view, nil
}

func (s *AIChannelService) filingDraftTarget(ctx context.Context, key string, input FilingTestInput) (provider.FilingTarget, error) {
	if _, err := s.load(ctx, key); err != nil {
		return provider.FilingTarget{}, err
	}
	if !provider.IsOfficialFilingHost(input.BaseURL) {
		return provider.FilingTarget{}, errcode.ErrInvalidParams.WithMsg("请使用方舟或 BytePlus 官方渠道地址")
	}
	target := provider.FilingTarget{ChannelKey: key, BaseURL: strings.TrimSpace(input.BaseURL), GroupID: strings.TrimSpace(input.GroupID),
		ProjectName: strings.TrimSpace(input.ProjectName), AccessKey: strings.TrimSpace(input.AccessKey), SecretKey: strings.TrimSpace(input.SecretKey)}
	if target.AccessKey == "" && target.SecretKey == "" {
		if err := s.LoadFilingKeys(ctx, &target); err != nil {
			return target, err
		}
	}
	if target.AccessKey == "" || target.SecretKey == "" {
		return target, errcode.ErrInvalidParams.WithMsg("请同时填写 IAM Access Key 和 Secret Key，或使用已保存的完整密钥")
	}
	return target, nil
}

// LoadFilingKeys 读取目标渠道的备案签名凭证。
func (s *AIChannelService) LoadFilingKeys(ctx context.Context, target *provider.FilingTarget) error {
	ak, err := s.secretOrEmpty(ctx, model.ChannelFilingAccessKeyName(target.ChannelKey))
	if err != nil {
		return err
	}
	sk, err := s.secretOrEmpty(ctx, model.ChannelFilingSecretKeyName(target.ChannelKey))
	target.AccessKey, target.SecretKey = ak, sk
	return err
}

func filingDiagnostic(err error, fallback string) *model.FilingDiagnostic {
	diagnostic := &model.FilingDiagnostic{Message: fallback}
	var upstream *provider.FilingError
	if errors.As(err, &upstream) {
		diagnostic.Code, diagnostic.RequestID = upstream.Code, upstream.RequestID
		diagnostic.Message = filingMessage(upstream.Code, upstream.HTTP, fallback)
	}
	return diagnostic
}

func filingMessage(code string, httpStatus int, fallback string) string {
	if httpStatus == 401 || httpStatus == 403 || strings.Contains(code, "Signature") || strings.Contains(code, "AccessDenied") || strings.Contains(code, "AccessKey") {
		return "请检查火山引擎 IAM 密钥、方舟操作权限及素材组所属账号"
	}
	if httpStatus == 429 {
		return "方舟请求达到限流，请稍后再试"
	}
	switch code {
	case "GroupMismatch", "InvalidParameter", "ResourceNotFound", "AssetGroupNotFound":
		return "请核对方舟站点、素材组 ID 和项目名，项目名需与素材组一致"
	case "UnsupportedGroupType":
		return "请在渠道里选择 AIGC 虚拟人像或活体真人私域素材组"
	case "ConfigurationOrImage":
		return "请确认图片仍可访问，并请管理员测试当前素材组配置"
	case "DownloadFailed":
		return "方舟无法下载图片，请检查素材链接的公网访问和签名有效期"
	case "FaceMismatch":
		return "请换用与该素材组认证真人一致的授权图片"
	case "FormatUnsupported", "FormatUndetectable", "TypeMismatch", "TranscodingFailed":
		return "请换用可正常打开的 JPEG、PNG 或其他方舟支持的图片"
	case "WidthTooSmall", "HeightTooSmall", "WidthTooLarge", "HeightTooLarge", "AspectRatioTooSmall", "AspectRatioTooLarge", "FileSizeTooLarge":
		return "请调整图片：宽高须大于 300 且小于 6000 像素，宽高比须大于 0.4 且小于 2.5，文件小于 30 MB"
	case "ModerationServiceErrorUploadFailed", "InternalError":
		return "方舟处理素材时发生内部异常，请稍后重试"
	case "ContentRestricted", "InputImageSensitiveContentDetected", "InputImageSensitiveContentDetected.PolicyViolation":
		return "图片未通过方舟内容审核，请换用符合要求的素材"
	default:
		return fallback
	}
}

// FilingGroupInitializeResult 返回显式初始化 AIGC 素材组的结果。
type FilingGroupInitializeResult struct {
	Site       string                  `json:"site"`
	Group      *provider.FilingGroup   `json:"group,omitempty"`
	Created    bool                    `json:"created"`
	Diagnostic *model.FilingDiagnostic `json:"diagnostic,omitempty"`
}

// InitializeFilingGroup 复用或创建当前渠道的 AIGC 素材组，并在核验成功后写回渠道配置。
func (s *AIChannelService) InitializeFilingGroup(ctx context.Context, key string) (*FilingGroupInitializeResult, error) {
	if s.filing == nil || s.filingCreator == nil {
		return nil, errcode.ErrFilingUpstream
	}
	ch, err := s.load(ctx, key)
	if err != nil {
		return nil, err
	}
	f := decodeFiling(ch.FilingJSON)
	view := &FilingGroupInitializeResult{Site: provider.FilingSiteFor(ch.BaseURL).Name}
	if !f.Enabled {
		return nil, errcode.ErrChannelInvalid.WithMsg("请先启用虚拟人像库，再初始化素材组")
	}
	if !provider.IsOfficialFilingHost(ch.BaseURL) {
		return nil, errcode.ErrChannelInvalid.WithMsg("虚拟人像库只支持方舟或 BytePlus 官方渠道")
	}
	target, err := s.filingDraftTarget(ctx, key, FilingTestInput{BaseURL: ch.BaseURL, GroupID: f.GroupID, ProjectName: f.ProjectName})
	if err != nil {
		return nil, err
	}

	s.filingMu.Lock()
	defer s.filingMu.Unlock()
	if f.GroupID != "" {
		return s.verifyFilingGroup(ctx, ch, f, target, view)
	}
	group, err := s.findFilingGroup(ctx, target, "AIGC", "video-canvas-"+key)
	if err != nil {
		view.Diagnostic = filingDiagnostic(err, "查询已有 AIGC 素材组失败，请检查 ListAssetGroups 权限")
		return view, nil
	}
	if group == nil {
		id, createErr := s.filingCreator.CreateAssetGroup(ctx, target)
		if createErr != nil {
			var upstream *provider.FilingError
			if errors.As(createErr, &upstream) && upstream.Uncertain {
				group, err = s.findFilingGroup(ctx, target, "AIGC", "video-canvas-"+key)
				if err == nil && group != nil {
					target.GroupID = group.ID
					return s.persistVerifiedFilingGroup(ctx, ch, f, target, group, view)
				}
				view.Diagnostic = &model.FilingDiagnostic{
					Code: upstream.Code, RequestID: upstream.RequestID,
					Message: "创建结果待确认，系统已先查询已有素材组，确认后再继续初始化",
				}
				return view, nil
			}
			view.Diagnostic = filingDiagnostic(createErr, "创建 AIGC 素材组失败，请稍后重试")
			return view, nil
		}
		target.GroupID = id
		view.Created = true
		group = &provider.FilingGroup{ID: id, Name: "video-canvas-" + key, Type: "AIGC", Project: projectName(f.ProjectName)}
	}
	target.GroupID = group.ID
	return s.persistVerifiedFilingGroup(ctx, ch, f, target, group, view)
}

// verifyFilingGroup 检查已有绑定，避免自动初始化覆盖人工选择的素材组。
func (s *AIChannelService) verifyFilingGroup(ctx context.Context, ch *model.AIChannel, f model.ChannelFiling, target provider.FilingTarget, view *FilingGroupInitializeResult) (*FilingGroupInitializeResult, error) {
	group, err := s.filing.GetAssetGroup(ctx, target)
	if err != nil {
		view.Diagnostic = filingDiagnostic(err, "已有素材组无法验证，请核对项目名和素材组 ID")
		return view, nil
	}
	if group.Type != "AIGC" {
		view.Diagnostic = &model.FilingDiagnostic{Code: "UnsupportedGroupType", RequestID: group.RequestID, Message: "自动初始化只支持 AIGC 素材组，请选择已有的活体真人组"}
		return view, nil
	}
	return s.persistVerifiedFilingGroup(ctx, ch, f, target, &group, view)
}

// findFilingGroup 在项目和组类型内分页查找名称唯一的候选组。
func (s *AIChannelService) findFilingGroup(ctx context.Context, target provider.FilingTarget, groupType, name string) (*provider.FilingGroup, error) {
	var found *provider.FilingGroup
	next := ""
	for pageNo := 0; pageNo < 20; pageNo++ {
		page, err := s.filing.ListAssetGroups(ctx, target, groupType, next)
		if err != nil {
			return nil, err
		}
		for i := range page.Items {
			item := page.Items[i]
			if item.Name != name {
				continue
			}
			if found != nil && found.ID != item.ID {
				return nil, &provider.FilingError{Action: "ListAssetGroups", Code: "MultipleMatches", RequestID: item.RequestID}
			}
			candidate := item
			found = &candidate
		}
		if page.NextToken == "" {
			return found, nil
		}
		next = page.NextToken
	}
	return nil, &provider.FilingError{Action: "ListAssetGroups", Code: "PaginationLimit"}
}

// persistVerifiedFilingGroup 通过详情核验后写回组 ID，并通知渠道配置刷新。
func (s *AIChannelService) persistVerifiedFilingGroup(ctx context.Context, ch *model.AIChannel, f model.ChannelFiling, target provider.FilingTarget, group *provider.FilingGroup, view *FilingGroupInitializeResult) (*FilingGroupInitializeResult, error) {
	verified, err := s.filing.GetAssetGroup(ctx, target)
	if err != nil {
		view.Diagnostic = filingDiagnostic(err, "素材组已创建，但详情核验失败，请稍后查询结果")
		return view, nil
	}
	if verified.Type != "AIGC" {
		view.Diagnostic = &model.FilingDiagnostic{Code: "UnsupportedGroupType", RequestID: verified.RequestID, Message: "自动初始化只支持 AIGC 素材组"}
		return view, nil
	}
	current, err := s.load(ctx, ch.Key)
	if err != nil {
		return nil, err
	}
	currentFiling := decodeFiling(current.FilingJSON)
	if current.BaseURL != ch.BaseURL || currentFiling.Enabled != f.Enabled || currentFiling.ProjectName != f.ProjectName || currentFiling.GroupID != f.GroupID {
		view.Diagnostic = &model.FilingDiagnostic{Code: "ConfigurationChanged", Message: "渠道配置已变化，初始化结果未自动写回，请重新测试当前配置"}
		return view, nil
	}
	f.GroupID = verified.ID
	f.ProjectName = projectName(f.ProjectName)
	raw, err := json.Marshal(f)
	if err != nil {
		return nil, fmt.Errorf("编码虚拟人像库配置失败：%w", err)
	}
	current.FilingJSON = model.JSONText(raw)
	if err := s.repo.UpdateChannel(ctx, current); err != nil {
		return nil, err
	}
	view.Group = &verified
	if group != nil && view.Group.ID == "" {
		view.Group = group
	}
	s.notifyChanged(ctx, "filing group initialized "+ch.Key)
	return view, nil
}

func projectName(value string) string {
	if strings.TrimSpace(value) == "" {
		return "default"
	}
	return strings.TrimSpace(value)
}
