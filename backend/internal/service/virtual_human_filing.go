package service

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// 本文件是真人库的备案提交：按渠道取目标、补交 / 重试、逐条提交并写回结果。
// 每条备案只用它自己渠道的凭证与素材组——各渠道是独立账号，素材 ID 天然不同，不能跨渠道复用。

// SubmitFilings 补交 / 重试一张图片的备案：只处理指定渠道上还没备案或失败的，已可用、审核中的跳过。
// channelKey 为空表示全部启用渠道；返回更新后的真人。
func (s *VirtualHumanService) SubmitFilings(
	ctx context.Context, userID, imageID uint64, channelKey string,
) (*model.VirtualHumanView, error) {
	img, err := s.loadImage(ctx, userID, imageID)
	if err != nil {
		return nil, err
	}
	h, err := s.loadHuman(ctx, userID, img.HumanID)
	if err != nil {
		return nil, err
	}
	targets, err := s.chooseTargets(ctx, nonEmpty(channelKey))
	if err != nil {
		return nil, err
	}
	if err := s.submitImage(ctx, img, h.Name, targets); err != nil {
		return nil, err
	}
	return s.humanView(ctx, userID, img.HumanID)
}

// SubmitHumanFilings 对一个真人的全部图片做补交 / 重试：新启用了 BytePlus 渠道后，用它把老图片补过去。
func (s *VirtualHumanService) SubmitHumanFilings(
	ctx context.Context, userID, humanID uint64, channelKey string,
) (*model.VirtualHumanView, error) {
	h, err := s.loadHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	targets, err := s.chooseTargets(ctx, nonEmpty(channelKey))
	if err != nil {
		return nil, err
	}
	for i := range images {
		if err := s.submitImage(ctx, &images[i], h.Name, targets); err != nil {
			return nil, err
		}
	}
	return s.humanView(ctx, userID, humanID)
}

// submitImage 把一张图片补交到 targets：缺记录的补建、（重新）失败的重新提交，已可用 / 审核中的跳过。
func (s *VirtualHumanService) submitImage(ctx context.Context, img *model.VirtualHumanImage, name string, targets []provider.FilingTarget) error {
	file, err := s.openFilingAsset(ctx, img.UserID, img.AssetID)
	if err != nil {
		return err
	}
	existing, err := s.repo.ListFilingsByImage(ctx, img.UserID, img.ID)
	if err != nil {
		return err
	}
	byChannel := make(map[string]*model.VirtualHumanImageFiling, len(existing))
	for i := range existing {
		byChannel[existing[i].ChannelKey] = &existing[i]
	}
	for _, t := range targets {
		f := byChannel[t.ChannelKey]
		if f == nil {
			f = &model.VirtualHumanImageFiling{
				UserID: img.UserID, ImageID: img.ID, AssetID: img.AssetID, ChannelKey: t.ChannelKey,
				Site: provider.FilingSiteFor(t.BaseURL).Name, Status: model.FilingPending,
			}
			if err := s.repo.CreateFiling(ctx, f); errors.Is(err, repository.ErrDuplicate) {
				continue // 并发下已被另一个请求建好，留给它提交
			} else if err != nil {
				return err
			}
		} else {
			if f.Status == model.FilingActive || f.Status == model.FilingPending {
				continue
			}
			f.Status, f.Error = model.FilingPending, ""
			if err := s.repo.UpdateFiling(ctx, f); err != nil && !errors.Is(err, repository.ErrNotFound) {
				return err
			}
		}
		if err := s.submitOne(ctx, f, t, file.URL, name); err != nil {
			return err
		}
	}
	return nil
}

// chooseTargets 取备案目标：channels 为空取全部启用渠道，否则只取这些渠道。
// 指定了渠道时按渠道单独取目标：没选中的渠道不建素材组，也不碰它的凭证。
// 指定的渠道没有启用虚拟人像库时按未配置报错，避免用户以为提交了其实没提交。
func (s *VirtualHumanService) chooseTargets(ctx context.Context, channels []string) ([]provider.FilingTarget, error) {
	if len(channels) == 0 {
		targets, err := s.filing.FilingTargets(ctx)
		if err != nil {
			return nil, err
		}
		if len(targets) == 0 {
			return nil, errcode.ErrFilingNotConfigured
		}
		return targets, nil
	}
	seen := map[string]bool{}
	picked := make([]provider.FilingTarget, 0, len(channels))
	for _, key := range channels {
		key = strings.TrimSpace(key)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		target, err := s.filing.FilingTarget(ctx, key)
		if err != nil {
			return nil, err
		}
		if target != nil {
			picked = append(picked, *target)
		}
	}
	if len(picked) == 0 {
		return nil, errcode.ErrFilingNotConfigured.WithMsg("所选渠道没有启用虚拟人像库")
	}
	return picked, nil
}

// openFilingAsset 校验素材归属与类型，返回打开的素材（只用它的地址和文件名，内容已关闭）。
func (s *VirtualHumanService) openFilingAsset(ctx context.Context, userID, assetID uint64) (*provider.AssetFile, error) {
	file, err := s.assets.Open(ctx, userID, assetID)
	if errors.Is(err, provider.ErrAssetNotFound) {
		return nil, errcode.ErrVirtualHumanInvalid.WithMsg("素材不存在")
	} else if err != nil {
		return nil, err
	}
	_ = file.Body.Close() // 只要地址，不读内容
	if file.Asset.Kind != "image" {
		return nil, errcode.ErrVirtualHumanInvalid.WithMsg("只能把图片加入真人库")
	}
	// 方舟要从公网拉图：对象存储的地址可以；本地存储配了公网 base_url 时也是绝对地址，同样可以。
	// 相对地址（base_url 没配）指向本服务自己，方舟拉不到，提前拦下，免得提交后才失败
	if !file.Remote && !isAbsoluteHTTPURL(file.URL) {
		return nil, errcode.ErrVirtualHumanImageNotPublic
	}
	return file, nil
}

// isAbsoluteHTTPURL 判断地址是不是带主机名的 http(s) 绝对地址。
func isAbsoluteHTTPURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// newFilings 按目标渠道生成待提交的备案行（还没写库，ID 由事务回填）。
func newFilings(img *model.VirtualHumanImage, targets []provider.FilingTarget) []model.VirtualHumanImageFiling {
	rows := make([]model.VirtualHumanImageFiling, 0, len(targets))
	for _, t := range targets {
		rows = append(rows, model.VirtualHumanImageFiling{
			UserID: img.UserID, AssetID: img.AssetID, ChannelKey: t.ChannelKey,
			Site: provider.FilingSiteFor(t.BaseURL).Name, Status: model.FilingPending,
		})
	}
	return rows
}

// submitAll 把一张图片提交到各渠道；每个渠道单独成败，失败只标记该渠道。只有写库失败才返回错误。
func (s *VirtualHumanService) submitAll(
	ctx context.Context, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling,
	targets []provider.FilingTarget, imageURL, name string,
) error {
	byChannel := make(map[string]provider.FilingTarget, len(targets))
	for _, t := range targets {
		byChannel[t.ChannelKey] = t
	}
	for i := range filings {
		t, ok := byChannel[filings[i].ChannelKey]
		if !ok {
			continue
		}
		if err := s.submitOne(ctx, &filings[i], t, imageURL, name); err != nil {
			return err
		}
	}
	return nil
}

// submitOne 提交一个渠道的备案并写回结果：成功记下方舟素材 ID、进入审核中；
// 失败标记失败并写用户看得懂的原因，上游原文只进日志。只有写库失败才返回错误。
func (s *VirtualHumanService) submitOne(
	ctx context.Context, f *model.VirtualHumanImageFiling, target provider.FilingTarget, imageURL, name string,
) error {
	arkID, err := s.client.CreateAsset(ctx, target, imageURL, name)
	if err != nil {
		logger.Warn("提交方舟虚拟人像库失败", zap.Uint64("filing_id", f.ID), zap.String("channel", f.ChannelKey), zap.Error(err))
		f.ArkAssetID, f.Status, f.Error = "", model.FilingFailed, filingSubmitFailedMsg
	} else {
		f.ArkAssetID, f.Status, f.Error = arkID, model.FilingPending, ""
	}
	if err := s.repo.UpdateFiling(ctx, f); err != nil && !errors.Is(err, repository.ErrNotFound) {
		return err
	}
	return nil
}

// nonEmpty 把空串变成空切片，方便 chooseTargets 区分「指定渠道」与「全部渠道」。
func nonEmpty(key string) []string {
	if strings.TrimSpace(key) == "" {
		return nil
	}
	return []string{key}
}
