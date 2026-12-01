package service

import (
	"context"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/provider"
)

// 本文件把真人、图片与各渠道备案组装成前端视图。

// humanView 重新读出一个真人并组装视图。
func (s *VirtualHumanService) humanView(ctx context.Context, userID, humanID uint64) (*model.VirtualHumanView, error) {
	h, err := s.loadHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	images, err := s.repo.ListImagesByHuman(ctx, userID, humanID)
	if err != nil {
		return nil, err
	}
	var filings []model.VirtualHumanImageFiling
	for i := range images {
		rows, err := s.repo.ListFilingsByImage(ctx, userID, images[i].ID)
		if err != nil {
			return nil, err
		}
		filings = append(filings, rows...)
	}
	channels, err := s.filing.FilingChannels(ctx)
	if err != nil {
		return nil, err
	}
	items, err := s.buildViews(ctx, userID, []model.VirtualHuman{*h}, images, filings, channels)
	if err != nil {
		return nil, err
	}
	return &items[0], nil
}

// buildViews 把真人和图片组装成视图：图片按传入顺序归到各自的真人下，素材一次批量查出（不属于该用户的按已删除处理），
// 备案按图片聚合。channels 用来补渠道名；渠道已被删掉的备案只留站点快照。
func (s *VirtualHumanService) buildViews(
	ctx context.Context, userID uint64, humans []model.VirtualHuman, images []model.VirtualHumanImage,
	filings []model.VirtualHumanImageFiling, channels []model.FilingChannelView,
) ([]model.VirtualHumanView, error) {
	assets, err := s.assetViews(ctx, userID, images)
	if err != nil {
		return nil, err
	}
	byChannel := make(map[string]model.FilingChannelView, len(channels))
	for _, c := range channels {
		byChannel[c.Key] = c
	}
	filingsOf := map[uint64][]model.VirtualHumanFilingView{}
	for _, f := range filings {
		label := provider.FilingSiteShortLabel(f.Site)
		name := ""
		if c, ok := byChannel[f.ChannelKey]; ok {
			name, label = c.Name, c.SiteLabel
		}
		filingsOf[f.ImageID] = append(filingsOf[f.ImageID], model.VirtualHumanFilingView{
			ChannelKey: f.ChannelKey, ChannelName: name, Site: f.Site, SiteLabel: label,
			Status: f.Status, Error: f.Error,
		})
	}
	byHuman := map[uint64][]model.VirtualHumanImageView{}
	for _, img := range images {
		items := filingsOf[img.ID]
		if items == nil {
			items = []model.VirtualHumanFilingView{}
		}
		byHuman[img.HumanID] = append(byHuman[img.HumanID], model.VirtualHumanImageView{
			ID: idcodec.ID(img.ID), Asset: assets[img.AssetID], Status: imageStatus(items), Error: imageError(items), Filings: items,
		})
	}
	out := make([]model.VirtualHumanView, 0, len(humans))
	for _, h := range humans {
		imgs := byHuman[h.ID]
		if imgs == nil {
			imgs = []model.VirtualHumanImageView{}
		}
		out = append(out, model.VirtualHumanView{
			ID: idcodec.ID(h.ID), Name: h.Name, Status: humanStatus(imgs), Images: imgs, CreatedAt: h.CreatedAt,
		})
	}
	return out, nil
}

// assetViews 批量查出图片对应的素材视图，键是素材 ID。
func (s *VirtualHumanService) assetViews(ctx context.Context, userID uint64, images []model.VirtualHumanImage) (map[uint64]*model.AssetView, error) {
	ids := make([]uint64, 0, len(images))
	for _, img := range images {
		ids = append(ids, img.AssetID)
	}
	out := map[uint64]*model.AssetView{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.assetRows.ListByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		if rows[i].UserID != userID {
			continue
		}
		v, err := s.views.ViewOf(ctx, &rows[i])
		if err != nil {
			return nil, err
		}
		out[rows[i].ID] = v
	}
	return out, nil
}

// imageStatus 由各渠道的备案状态得出图片的整体状态：有一个渠道可用就算可用（生成时按渠道取），
// 否则有审核中的算审核中，否则失败。
func imageStatus(filings []model.VirtualHumanFilingView) string {
	pending := false
	for _, f := range filings {
		if f.Status == model.FilingActive {
			return model.FilingActive
		}
		pending = pending || f.Status == model.FilingPending
	}
	if pending {
		return model.FilingPending
	}
	return model.FilingFailed
}

// imageError 取第一条失败原因给卡片展示。
func imageError(filings []model.VirtualHumanFilingView) string {
	for _, f := range filings {
		if f.Status == model.FilingFailed && f.Error != "" {
			return f.Error
		}
	}
	return ""
}

// humanStatus 由图片状态得出真人的整体状态：有一张可用就算可用（引用时只带可用的图），否则有审核中的算审核中，否则失败。
func humanStatus(images []model.VirtualHumanImageView) string {
	pending := false
	for _, img := range images {
		if img.Status == model.FilingActive {
			return model.FilingActive
		}
		pending = pending || img.Status == model.FilingPending
	}
	if pending {
		return model.FilingPending
	}
	return model.FilingFailed
}
