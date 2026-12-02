package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// VirtualHumanRepo 是真人库的数据访问接口（真实实现是 repository.VirtualHumanRepository）。
type VirtualHumanRepo interface {
	// ListHumans 返回用户全部真人，新建的在前。
	ListHumans(ctx context.Context, userID uint64) ([]model.VirtualHuman, error)
	// CountHumans 统计用户的真人数。
	CountHumans(ctx context.Context, userID uint64) (int64, error)
	// GetHuman 按 id + user_id 查询真人，不存在返回 repository.ErrNotFound。
	GetHuman(ctx context.Context, userID, id uint64) (*model.VirtualHuman, error)
	// RenameHuman 修改真人名称，不存在返回 repository.ErrNotFound。
	RenameHuman(ctx context.Context, userID, id uint64, name string) error
	// CreateHumanWithImageAndFilings 在一个事务里新建真人、第一张图片和它在各渠道的备案行；
	// 素材已在真人库里返回 repository.ErrDuplicate。
	CreateHumanWithImageAndFilings(ctx context.Context, h *model.VirtualHuman, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling) error
	// DeleteHuman 在一个事务里删除真人、它的全部图片和备案行，不存在返回 repository.ErrNotFound。
	DeleteHuman(ctx context.Context, userID, id uint64) error
	// ListImages 返回用户全部真人图片，按真人、sort、id 升序。
	ListImages(ctx context.Context, userID uint64) ([]model.VirtualHumanImage, error)
	// ListImagesByHuman 返回一个真人的图片，按 sort、id 升序。
	ListImagesByHuman(ctx context.Context, userID, humanID uint64) ([]model.VirtualHumanImage, error)
	// GetImage 按 id + user_id 查询图片，不存在返回 repository.ErrNotFound。
	GetImage(ctx context.Context, userID, id uint64) (*model.VirtualHumanImage, error)
	// GetImageByAsset 按 user_id + asset_id 查询图片，不在真人库里返回 repository.ErrNotFound。
	GetImageByAsset(ctx context.Context, userID, assetID uint64) (*model.VirtualHumanImage, error)
	// CreateImageInHumanWithFilings 确认真人仍存在后新建图片和备案行：真人不存在返回 repository.ErrNotFound，
	// 素材重复返回 repository.ErrDuplicate。
	CreateImageInHumanWithFilings(ctx context.Context, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling) error
	// ListFilings 返回用户全部图片的备案记录。
	ListFilings(ctx context.Context, userID uint64) ([]model.VirtualHumanImageFiling, error)
	// ListFilingsByImage 返回一张图片在各渠道的备案记录。
	ListFilingsByImage(ctx context.Context, userID, imageID uint64) ([]model.VirtualHumanImageFiling, error)
	// CreateFiling 新建一条备案记录，同一 (用户, 素材, 渠道) 重复返回 repository.ErrDuplicate。
	CreateFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error
	// UpdateFiling 写回备案的方舟素材 ID、状态与失败原因，不存在返回 repository.ErrNotFound。
	UpdateFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error
	// DeleteFiling 删除一条备案记录，不存在返回 repository.ErrNotFound。
	DeleteFiling(ctx context.Context, userID, id uint64) error
	// SetImageSort 修改图片顺序，不存在返回 repository.ErrNotFound。
	SetImageSort(ctx context.Context, userID, id uint64, sort int) error
	// DeleteImage 删除一张图片行和它的备案行，不存在返回 repository.ErrNotFound。
	DeleteImage(ctx context.Context, userID, id uint64) error
}

// VirtualHumanCanvases 查哪些画布的角色卡用到了某些素材（真实实现是 repository.CanvasProjectRepository）。
type VirtualHumanCanvases interface {
	// CanvasesUsingAssets 返回该用户未删除的画布里，角色卡主图或补充图用到这些素材（十进制字符串）的画布内容。
	CanvasesUsingAssets(ctx context.Context, userID uint64, assetIDs []string) ([]model.CanvasPayloadRow, error)
}

// VirtualHumanAssetRows 按 ID 批量查素材（真实实现是 repository.AssetRepository）。
type VirtualHumanAssetRows interface {
	// ListByIDs 按 id 批量查询，不存在的缺席；不按用户过滤，调用方自己校验归属。
	ListByIDs(ctx context.Context, ids []uint64) ([]model.Asset, error)
}

// FilingTargetSource 给出可用的备案渠道与凭证（真实实现是 AIChannelService）。
// 方舟与 BytePlus 可以同时启用，所以这里返回的是「全部可用渠道」而不是单个目标。
type FilingTargetSource interface {
	// FilingChannels 返回启用了虚拟人像库且 AK/SK 配齐的渠道；没有返回空切片。
	FilingChannels(ctx context.Context) ([]model.FilingChannelView, error)
	// FilingTargets 返回全部备案目标，素材组缺失时补建。
	FilingTargets(ctx context.Context) ([]provider.FilingTarget, error)
	// FilingTarget 返回指定渠道的备案目标；没启用、没配齐或渠道已删除时返回 nil, nil。
	FilingTarget(ctx context.Context, channelKey string) (*provider.FilingTarget, error)
}

// FilingClient 调方舟虚拟人像库（真实实现是 provider/arkasset.Client）。
type FilingClient interface {
	// CreateAsset 把一张图片上传到素材组（异步审核），返回方舟素材 ID。
	CreateAsset(ctx context.Context, t provider.FilingTarget, imageURL, name string) (string, error)
	// GetAsset 查询素材的审核状态，返回 provider.FilingAsset*。
	GetAsset(ctx context.Context, t provider.FilingTarget, assetID string) (string, error)
	// DeleteAsset 删除素材，不可恢复。
	DeleteAsset(ctx context.Context, t provider.FilingTarget, assetID string) error
}

// VirtualHumanDeps 是真人库服务的依赖。
type VirtualHumanDeps struct {
	Repo      VirtualHumanRepo
	Canvases  VirtualHumanCanvases
	Assets    provider.AssetStore // 校验素材归属并拿到方舟能访问的地址
	AssetRows VirtualHumanAssetRows
	Views     AssetLibraryViewer
	Filing    FilingTargetSource
	Client    FilingClient
	Now       func() time.Time // 刷新节流用，测试里可替换；nil 用 time.Now
}

// VirtualHumanService 是真人库的业务：只在个人资产库里加入 / 移除真人，每张图在每个启用渠道上分别备案；
// 角色卡等其他地方只是引用这些图片（素材 ID），生成时由 FiledAssetResolver 按任务所走的渠道换成 asset://。
type VirtualHumanService struct {
	repo      VirtualHumanRepo
	canvases  VirtualHumanCanvases
	assets    provider.AssetStore
	assetRows VirtualHumanAssetRows
	views     AssetLibraryViewer
	filing    FilingTargetSource
	client    FilingClient
	now       func() time.Time

	mu          sync.Mutex
	lastRefresh map[uint64]time.Time // 每个用户上次向方舟刷新审核状态的时间
}

// NewVirtualHumanService 创建真人库服务。
func NewVirtualHumanService(d VirtualHumanDeps) *VirtualHumanService {
	now := d.Now
	if now == nil {
		now = time.Now
	}
	return &VirtualHumanService{
		repo: d.Repo, canvases: d.Canvases, assets: d.Assets, assetRows: d.AssetRows, views: d.Views,
		filing: d.Filing, client: d.Client, now: now, lastRefresh: map[uint64]time.Time{},
	}
}

// refreshInterval 是同一用户两次向方舟刷新审核状态的最小间隔：页面每 3 秒轮询一次，
// 多个标签页同时开着也不会把 GetAsset（账号级 100 QPS）打满。
const refreshInterval = 3 * time.Second

// submissionStaleAfter 是「提交动作没走完」的判定时间：进程在提交途中退出时，备案行会停在
// pending 且没有方舟素材 ID，刷新时按这个时长把它判失败，让用户能重新提交，不会永远转圈。
const submissionStaleAfter = 10 * time.Minute

// 给用户看的备案失败原因。
// 审核结论用固定文案；提交失败由 filingErrText 从上游错误整理 —— 权限类要说清「找管理员授权」，
// 否则用户只会反复点提交。上游原文一律只进日志。
const (
	filingSubmitFailedMsg = "提交方舟失败，请稍后重新提交"
	filingRejectedMsg     = "方舟审核未通过，请换一张清晰的正面照"
	filingIncompleteMsg   = "提交未完成，请重新提交"
)

// List 返回当前用户的全部真人（新建的在前）、可备案的渠道和是否有渠道可用。
// refresh 为真时先向方舟刷新审核中的图片（同一用户 3 秒内只刷新一次）；方舟没有回调，页面靠轮询它拿到结果。
func (s *VirtualHumanService) List(ctx context.Context, userID uint64, refresh bool) (*model.VirtualHumanListView, error) {
	// 1. 可备案的渠道：决定能不能刷新、页面上能不能加入新图片，也用来显示「方舟 / BytePlus」
	channels, err := s.filing.FilingChannels(ctx)
	if err != nil {
		return nil, err
	}
	// 2. 刷新审核中的备案；单条查询失败只记日志、保持审核中，不影响列表
	if refresh && len(channels) > 0 && s.takeRefreshSlot(userID) {
		if err := s.refreshPending(ctx, userID); err != nil {
			return nil, err
		}
	}
	// 3. 组装视图
	humans, err := s.repo.ListHumans(ctx, userID)
	if err != nil {
		return nil, err
	}
	images, err := s.repo.ListImages(ctx, userID)
	if err != nil {
		return nil, err
	}
	filings, err := s.repo.ListFilings(ctx, userID)
	if err != nil {
		return nil, err
	}
	items, err := s.buildViews(ctx, userID, humans, images, filings, channels)
	if err != nil {
		return nil, err
	}
	if channels == nil {
		channels = []model.FilingChannelView{}
	}
	return &model.VirtualHumanListView{Items: items, FilingReady: len(channels) > 0, Channels: channels}, nil
}

// takeRefreshSlot 判断这个用户现在能不能刷新：距上次超过 refreshInterval 才放行，并记下这次的时间。
func (s *VirtualHumanService) takeRefreshSlot(userID uint64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if last, ok := s.lastRefresh[userID]; ok && now.Sub(last) < refreshInterval {
		return false
	}
	s.lastRefresh[userID] = now
	return true
}

// refreshPending 逐条查询审核中的备案并写回结果。
func (s *VirtualHumanService) refreshPending(ctx context.Context, userID uint64) error {
	filings, err := s.repo.ListFilings(ctx, userID)
	if err != nil {
		return err
	}
	targets := map[string]*provider.FilingTarget{}
	for i := range filings {
		f := &filings[i]
		if f.Status != model.FilingPending {
			continue
		}
		if err := s.refreshFiling(ctx, f, targets); err != nil {
			return err
		}
	}
	return nil
}

// refreshFiling 刷新一条审核中的备案：
// 提交动作没走完（pending 且没有素材 ID）超过 submissionStaleAfter 的判失败，否则查它所属渠道的方舟状态。
// 渠道已停用或被删除的拿不到凭证，跳过。
func (s *VirtualHumanService) refreshFiling(
	ctx context.Context, f *model.VirtualHumanImageFiling, targets map[string]*provider.FilingTarget,
) error {
	if f.ArkAssetID == "" {
		if s.now().Sub(f.UpdatedAt) < submissionStaleAfter {
			return nil
		}
		f.Status, f.Error = model.FilingFailed, filingIncompleteMsg
		return s.writeFiling(ctx, f)
	}
	target, err := s.filingTargetOf(ctx, f.ChannelKey, targets)
	if err != nil || target == nil {
		return err
	}
	status, err := s.client.GetAsset(ctx, *target, f.ArkAssetID)
	if err != nil {
		logger.Warn("查询方舟素材状态失败", zap.Uint64("filing_id", f.ID), zap.String("channel", f.ChannelKey), zap.Error(err))
		return nil
	}
	switch status {
	case provider.FilingAssetActive:
		f.Status, f.Error = model.FilingActive, ""
	case provider.FilingAssetFailed:
		f.Status, f.Error = model.FilingFailed, filingRejectedMsg
	default:
		return nil
	}
	return s.writeFiling(ctx, f)
}

// filingTargetOf 取某渠道的备案目标，同一次刷新里按渠道缓存，避免每张图都读一遍配置。
func (s *VirtualHumanService) filingTargetOf(
	ctx context.Context, channelKey string, cache map[string]*provider.FilingTarget,
) (*provider.FilingTarget, error) {
	if target, ok := cache[channelKey]; ok {
		return target, nil
	}
	target, err := s.filing.FilingTarget(ctx, channelKey)
	if err != nil {
		return nil, err
	}
	cache[channelKey] = target
	return target, nil
}

// writeFiling 写回一条备案，记录已不存在时忽略（真人刚被删掉）。
func (s *VirtualHumanService) writeFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error {
	if err := s.repo.UpdateFiling(ctx, f); err != nil && !errors.Is(err, repository.ErrNotFound) {
		return err
	}
	return nil
}

// Create 用一张图片新建真人并立即提交备案，返回新真人。名称去首尾空白后 1–30 字，每用户最多 200 个真人。
// channels 为空表示提交到全部启用渠道；不为空时只提交这些渠道（用户可以只给方舟备案，之后再补 BytePlus）。
// 提交方舟失败不算创建失败：该渠道标记为失败并写明原因，用户可以重新提交。
func (s *VirtualHumanService) Create(
	ctx context.Context, userID uint64, name string, assetID uint64, channels []string,
) (*model.VirtualHumanView, error) {
	// 1. 校验名称与数量上限；上限先查再建，并发下可能略微超出，可接受（防滥用，不是计费约束）
	name, err := normalizeHumanName(name)
	if err != nil {
		return nil, err
	}
	n, err := s.repo.CountHumans(ctx, userID)
	if err != nil {
		return nil, err
	}
	if n >= model.MaxVirtualHumans {
		return nil, errcode.ErrVirtualHumanLimit
	}
	// 2. 备案渠道要配好，素材要是自己的、在对象存储里的图片
	targets, file, err := s.prepareFiling(ctx, userID, assetID, channels)
	if err != nil {
		return nil, err
	}
	// 3. 建真人、图片、各渠道的备案行（审核中）；素材已在真人库里由唯一索引兜底
	h := &model.VirtualHuman{UserID: userID, Name: name}
	img := &model.VirtualHumanImage{UserID: userID, AssetID: assetID}
	filings := newFilings(img, targets)
	if err := s.repo.CreateHumanWithImageAndFilings(ctx, h, img, filings); errors.Is(err, repository.ErrDuplicate) {
		return nil, errcode.ErrVirtualHumanImageDup
	} else if err != nil {
		return nil, err
	}
	// 4. 事务外逐个渠道提交（网络调用不进事务）
	if err := s.submitAll(ctx, img, filings, targets, file.URL, name); err != nil {
		return nil, err
	}
	return s.humanView(ctx, userID, h.ID)
}

// AddImage 给真人加一张图片并立即提交备案，返回更新后的真人。每个真人最多 5 张图。
func (s *VirtualHumanService) AddImage(
	ctx context.Context, userID, humanID, assetID uint64, channels []string,
) (*model.VirtualHumanView, error) {
	// 1. 真人要存在，图片没满；新图片排在最后
	h, err := s.loadHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	if len(images) >= model.MaxVirtualHumanImages {
		return nil, errcode.ErrVirtualHumanImageLimit
	}
	sortNo := 0
	for _, img := range images {
		sortNo = max(sortNo, img.Sort+1)
	}
	// 2. 校验备案配置与素材
	targets, file, err := s.prepareFiling(ctx, userID, assetID, channels)
	if err != nil {
		return nil, err
	}
	// 3. 建图片与备案行：真人刚被删掉返回不存在，素材已在真人库里返回重复
	img := &model.VirtualHumanImage{UserID: userID, HumanID: humanID, AssetID: assetID, Sort: sortNo}
	filings := newFilings(img, targets)
	switch err := s.repo.CreateImageInHumanWithFilings(ctx, img, filings); {
	case errors.Is(err, repository.ErrNotFound):
		return nil, errcode.ErrVirtualHumanNotFound
	case errors.Is(err, repository.ErrDuplicate):
		return nil, errcode.ErrVirtualHumanImageDup
	case err != nil:
		return nil, err
	}
	// 4. 提交方舟
	if err := s.submitAll(ctx, img, filings, targets, file.URL, h.Name); err != nil {
		return nil, err
	}
	return s.humanView(ctx, userID, humanID)
}

// Rename 修改真人名称并返回更新后的真人。只改本地名称，不影响方舟侧已备案的素材。
func (s *VirtualHumanService) Rename(ctx context.Context, userID, humanID uint64, name string) (*model.VirtualHumanView, error) {
	name, err := normalizeHumanName(name)
	if err != nil {
		return nil, err
	}
	if err := s.repo.RenameHuman(ctx, userID, humanID, name); errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrVirtualHumanNotFound
	} else if err != nil {
		return nil, err
	}
	return s.humanView(ctx, userID, humanID)
}

// SetCover 把一张图片设为封面（排到第一张），返回更新后的真人。
func (s *VirtualHumanService) SetCover(ctx context.Context, userID, humanID, imageID uint64) (*model.VirtualHumanView, error) {
	// 1. 真人要存在，图片要属于这个真人
	if _, err := s.loadHuman(ctx, userID, humanID); err != nil {
		return nil, err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	found, minSort := false, 0
	for i, img := range images {
		found = found || img.ID == imageID
		if i == 0 || img.Sort < minSort {
			minSort = img.Sort
		}
	}
	if !found {
		return nil, errcode.ErrVirtualHumanImageNotFound
	}
	// 2. 排到最前：sort 取当前最小值减一，不用重排其余图片
	if err := s.repo.SetImageSort(ctx, userID, imageID, minSort-1); err != nil && !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	return s.humanView(ctx, userID, humanID)
}

// prepareFiling 校验能否提交备案：有可用的备案渠道，素材是当前用户的图片且地址方舟能从公网拉到。
// channels 为空表示全部启用渠道；不为空时只取这些渠道（都必须已启用）。
func (s *VirtualHumanService) prepareFiling(
	ctx context.Context, userID, assetID uint64, channels []string,
) ([]provider.FilingTarget, *provider.AssetFile, error) {
	targets, err := s.chooseTargets(ctx, channels)
	if err != nil {
		return nil, nil, err
	}
	file, err := s.openFilingAsset(ctx, userID, assetID)
	if err != nil {
		return nil, nil, err
	}
	return targets, file, nil
}

func (s *VirtualHumanService) loadHuman(ctx context.Context, userID, id uint64) (*model.VirtualHuman, error) {
	h, err := s.repo.GetHuman(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrVirtualHumanNotFound
	}
	return h, err
}

// loadImage 取图片，不存在翻译成 ErrVirtualHumanImageNotFound。
func (s *VirtualHumanService) loadImage(ctx context.Context, userID, id uint64) (*model.VirtualHumanImage, error) {
	img, err := s.repo.GetImage(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrVirtualHumanImageNotFound
	}
	return img, err
}

// normalizeHumanName 去首尾空白后校验名称长度（1–30 字）。
func normalizeHumanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", errcode.ErrVirtualHumanInvalid.WithMsg("名称不能为空")
	}
	if utf8.RuneCountInString(name) > model.MaxVirtualHumanNameLen {
		return "", errcode.ErrVirtualHumanInvalid.WithMsg("名称不能超过 30 个字")
	}
	return name, nil
}
