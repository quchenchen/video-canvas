package service

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// References 返回一个真人的图片被哪些角色卡使用（主图或补充图），移除前给用户看。
func (s *VirtualHumanService) References(ctx context.Context, userID, humanID uint64) (*model.VirtualHumanRefListView, error) {
	if _, err := s.loadHuman(ctx, userID, humanID); err != nil {
		return nil, err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	refs, err := s.refsOf(ctx, userID, images)
	if err != nil {
		return nil, err
	}
	return &model.VirtualHumanRefListView{Items: refs}, nil
}

// RemoveImage 从真人里移除一张图片，同时删除方舟侧的素材（不可恢复）；个人资产库里的原图不动。
// 还被角色卡用着的图片不能移除；真人只剩这一张时要改用移除真人。
func (s *VirtualHumanService) RemoveImage(ctx context.Context, userID, imageID uint64) error {
	// 1. 图片要存在，且不是真人唯一的一张
	img, err := s.loadImage(ctx, userID, imageID)
	if err != nil {
		return err
	}
	siblings, err := s.repo.ListImagesByHuman(ctx, userID, img.HumanID)
	if err != nil {
		return err
	}
	// 2. 引用检查：被角色卡用着就拒绝，提示里点名角色卡，让用户知道去哪里换
	refs, err := s.refsOf(ctx, userID, []model.VirtualHumanImage{*img})
	if err != nil {
		return err
	}
	if len(refs) > 0 {
		return inUseError(refs)
	}
	if len(siblings) <= 1 {
		return errcode.ErrVirtualHumanLastImage
	}
	// 3. 先删方舟侧再删本地：方舟删除失败就保留本地行让用户重试，避免方舟侧留下没人管的素材
	if err := s.deleteUpstream(ctx, []model.VirtualHumanImage{*img}); err != nil {
		return err
	}
	if err := s.repo.DeleteImage(ctx, userID, imageID); err != nil && !errors.Is(err, repository.ErrNotFound) {
		return err
	}
	return nil
}

// Remove 移除整个真人和它的全部图片，同时删除方舟侧的素材（不可恢复）；个人资产库里的原图不动。
// 任意一张图片还被角色卡用着就不能移除。
func (s *VirtualHumanService) Remove(ctx context.Context, userID, humanID uint64) error {
	// 1. 真人要存在
	if _, err := s.loadHuman(ctx, userID, humanID); err != nil {
		return err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return err
	}
	// 2. 引用检查
	refs, err := s.refsOf(ctx, userID, images)
	if err != nil {
		return err
	}
	if len(refs) > 0 {
		return inUseError(refs)
	}
	// 3. 先删方舟侧再删本地（原因同 RemoveImage）；中途失败时已删掉的会清空方舟素材 ID，重试只删剩下的
	if err := s.deleteUpstream(ctx, images); err != nil {
		return err
	}
	if err := s.repo.DeleteHuman(ctx, userID, humanID); errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrVirtualHumanNotFound
	} else if err != nil {
		return err
	}
	return nil
}

// deleteUpstream 删除图片在各渠道的方舟素材，每删掉一条就删掉本地备案行（中途失败后重试不会重复删）。
func (s *VirtualHumanService) deleteUpstream(ctx context.Context, images []model.VirtualHumanImage) error {
	for _, img := range images {
		filings, err := s.repo.ListFilingsByImage(ctx, img.UserID, img.ID)
		if err != nil {
			return err
		}
		for i := range filings {
			if err := s.deleteFilingUpstream(ctx, &filings[i]); err != nil {
				return err
			}
		}
	}
	return nil
}

// deleteFilingUpstream 删除一条备案在它自己渠道上的素材：各渠道素材 ID 不通用，只能回原渠道删。
// 没提交成功的（没有素材 ID）跳过；渠道已停用或被删除时拿不到凭证，只删本地记录并记日志
// ——不能因为管理员换了渠道就让用户永远删不掉。
func (s *VirtualHumanService) deleteFilingUpstream(ctx context.Context, f *model.VirtualHumanImageFiling) error {
	if f.ArkAssetID == "" {
		return nil
	}
	target, err := s.filing.FilingTarget(ctx, f.ChannelKey)
	if err != nil {
		return err
	}
	if target == nil {
		logger.Warn("真人图片的备案渠道已停用，只删除本地记录", zap.Uint64("filing_id", f.ID), zap.String("channel", f.ChannelKey))
		return nil
	}
	if err := s.client.DeleteAsset(ctx, *target, f.ArkAssetID); err != nil {
		logger.Warn("删除方舟素材失败", zap.Uint64("filing_id", f.ID), zap.String("channel", f.ChannelKey), zap.Error(err))
		return errcode.ErrFilingUpstream
	}
	if err := s.repo.DeleteFiling(ctx, f.UserID, f.ID); err != nil && !errors.Is(err, repository.ErrNotFound) {
		return err
	}
	return nil
}

// refsOf 找出这些图片被哪些角色卡使用：先用 SQL 粗筛出可能用到的画布，再解析画布内容精确到节点。
// 画布内容损坏的跳过（记日志），不让一张坏画布挡住移除。
func (s *VirtualHumanService) refsOf(ctx context.Context, userID uint64, images []model.VirtualHumanImage) ([]model.VirtualHumanRefView, error) {
	imageOf := make(map[string]uint64, len(images))
	ids := make([]string, 0, len(images))
	for _, img := range images {
		id := strconv.FormatUint(img.AssetID, 10)
		imageOf[id] = img.ID
		ids = append(ids, id)
	}
	rows, err := s.canvases.CanvasesUsingAssets(ctx, userID, ids)
	if err != nil {
		return nil, err
	}
	refs := []model.VirtualHumanRefView{}
	for _, row := range rows {
		uses, err := canvasdoc.CharacterImageUses(row.Payload)
		if err != nil {
			logger.Warn("解析画布内容失败，跳过引用检查", zap.Uint64("canvas_id", row.ID), zap.Error(err))
			continue
		}
		for _, use := range uses {
			for _, assetID := range use.AssetIDs {
				if imageID, ok := imageOf[assetID]; ok {
					refs = append(refs, model.VirtualHumanRefView{
						ImageID: idcodec.ID(imageID), CanvasID: idcodec.ID(row.ID), CanvasTitle: row.Title,
						NodeID: use.NodeID, NodeName: use.Name,
					})
				}
			}
		}
	}
	return refs, nil
}

// inUseError 生成「正被角色卡使用」的错误，提示里列出前几处（画布标题 · 角色名）。
func inUseError(refs []model.VirtualHumanRefView) error {
	const shown = 3
	var parts []string
	seen := map[string]bool{}
	for _, r := range refs {
		label := "《" + r.CanvasTitle + "》角色卡「" + r.NodeName + "」"
		if seen[label] {
			continue
		}
		seen[label] = true
		parts = append(parts, label)
	}
	msg := "图片正被" + strings.Join(parts[:min(len(parts), shown)], "、")
	if len(parts) > shown {
		msg += " 等 " + strconv.Itoa(len(parts)) + " 处"
	}
	return errcode.ErrVirtualHumanInUse.WithMsg(msg + "使用，先在角色卡里换掉或删掉")
}

// FiledAssetFilings 是 FiledAssetResolver 需要的数据访问（真实实现是 repository.VirtualHumanRepository）。
type FiledAssetFilings interface {
	// GetFilingByAssetChannel 按 (用户, 素材, 渠道) 查备案记录，没有返回 repository.ErrNotFound。
	GetFilingByAssetChannel(ctx context.Context, userID, assetID uint64, channelKey string) (*model.VirtualHumanImageFiling, error)
	// UpdateFiling 写回备案结果，不存在返回 repository.ErrNotFound。
	UpdateFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error
}

// pendingCheckTimeout 是生成时同步查一次审核状态的超时：挂在提交生成的关键路径上，不能把用户卡住。
const pendingCheckTimeout = 5 * time.Second

// FiledAssetResolver 实现 provider.FiledAssetResolver：生成时把真人库里备案可用的图片换成 asset://<方舟素材 ID>。
// 单独成一个类型，是因为插件执行器比渠道服务先组装，不能依赖完整的 VirtualHumanService；
// 查审核状态要用的备案目标和方舟客户端在渠道服务建好后由 UseFiling 接上。
type FiledAssetResolver struct {
	filings FiledAssetFilings
	filing  FilingTargetSource
	client  FilingClient
}

// NewFiledAssetResolver 创建解析器。
func NewFiledAssetResolver(filings FiledAssetFilings) *FiledAssetResolver {
	return &FiledAssetResolver{filings: filings}
}

// UseFiling 接上备案目标和方舟客户端，只在 initialize 组装时调用一次（之后不再改，不存在并发写）。
// 没接上时审核中的图片一律按普通图片传。
func (r *FiledAssetResolver) UseFiling(filing FilingTargetSource, client FilingClient) {
	r.filing, r.client = filing, client
}

// FiledAssetURI 返回素材在任务所走渠道上的方舟引用。只查这个渠道自己的备案记录：
// 各渠道是独立账号，素材 ID 不通用，方舟渠道的备案拿到 BytePlus 也用不了。
//   - 已可用：直接返回 asset://；
//   - 审核中：同步查一次方舟（5 秒超时）。用户刚提交备案就去生成时方舟往往已经通过，不能因为本地还没刷新
//     就退回普通地址去撞风控；查到通过或失败都写回，免得下次再查；
//   - 该渠道没备案、其余情况、以及任何查询出错，按未备案处理（照常传图片地址），只记日志。
func (r *FiledAssetResolver) FiledAssetURI(ctx context.Context, userID, assetID uint64, channelKey string) (string, bool) {
	f, err := r.filings.GetFilingByAssetChannel(ctx, userID, assetID, channelKey)
	if err != nil {
		if !errors.Is(err, repository.ErrNotFound) {
			logger.Warn("查询真人图片备案失败，按普通图片传", zap.Uint64("asset_id", assetID), zap.String("channel", channelKey), zap.Error(err))
		}
		return "", false
	}
	if f.ArkAssetID == "" {
		return "", false
	}
	switch f.Status {
	case model.FilingActive:
		return provider.FilingAssetURIPrefix + f.ArkAssetID, true
	case model.FilingPending:
		if r.checkPending(ctx, f) {
			return provider.FilingAssetURIPrefix + f.ArkAssetID, true
		}
	}
	return "", false
}

// checkPending 给一条审核中的备案同步查一次方舟状态，通过返回 true；出了结果（通过或失败）就写回。
// 它所属的渠道已停用或被删除时拿不到凭证，不查。
func (r *FiledAssetResolver) checkPending(ctx context.Context, f *model.VirtualHumanImageFiling) bool {
	if r.filing == nil || r.client == nil {
		return false
	}
	target, err := r.filing.FilingTarget(ctx, f.ChannelKey)
	if err != nil || target == nil {
		return false
	}
	checkCtx, cancel := context.WithTimeout(ctx, pendingCheckTimeout)
	defer cancel()
	status, err := r.client.GetAsset(checkCtx, *target, f.ArkAssetID)
	if err != nil {
		logger.Warn("生成前查询方舟素材状态失败，按普通图片传", zap.Uint64("filing_id", f.ID), zap.String("channel", f.ChannelKey), zap.Error(err))
		return false
	}
	switch status {
	case provider.FilingAssetActive:
		f.Status, f.Error = model.FilingActive, ""
	case provider.FilingAssetFailed:
		f.Status, f.Error = model.FilingFailed, filingRejectedMsg
	default:
		return false
	}
	if err := r.filings.UpdateFiling(ctx, f); err != nil && !errors.Is(err, repository.ErrNotFound) {
		logger.Warn("写回真人图片备案状态失败", zap.Uint64("filing_id", f.ID), zap.Error(err))
	}
	return f.Status == model.FilingActive
}
