package service

import (
	"context"
	"errors"
	"strings"
	"sync"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// 本文件是真人库的批量加入：一次最多 20 张，每张一个真人，并发提交到各备案渠道。

// BatchCreate 批量把图片加入真人库：每张图新建一个真人（名称留空取素材文件名），并提交到指定渠道备案。
// channels 为空表示全部启用渠道。单张失败不影响其余：失败的图片放进 Failed 返回，成功的真人照常返回。
func (s *VirtualHumanService) BatchCreate(
	ctx context.Context, userID uint64, items []model.BatchEnrollItem, channels []string,
) (*model.BatchEnrollResult, error) {
	if len(items) == 0 {
		return nil, errcode.ErrVirtualHumanInvalid.WithMsg("请选择要加入的图片")
	}
	if len(items) > model.MaxBatchEnrollItems {
		return nil, errcode.ErrVirtualHumanInvalid.WithMsg("一次最多加入 20 张图片")
	}
	// 1. 数量上限与备案渠道
	n, err := s.repo.CountHumans(ctx, userID)
	if err != nil {
		return nil, err
	}
	if n+int64(len(items)) > model.MaxVirtualHumans {
		return nil, errcode.ErrVirtualHumanLimit
	}
	targets, err := s.chooseTargets(ctx, channels)
	if err != nil {
		return nil, err
	}
	// 2. 逐张校验并把真人建出来：素材或名称不合法只记失败，不影响其余
	result := &model.BatchEnrollResult{Items: []model.VirtualHumanView{}, Failed: []model.BatchEnrollFailure{}}
	humans := make([]model.VirtualHuman, 0, len(items))
	work := make([]batchSubmitItem, 0, len(items))
	for _, item := range items {
		file, err := s.openFilingAsset(ctx, userID, item.AssetID)
		if err != nil {
			result.Failed = append(result.Failed, batchFailure(item, err))
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = defaultHumanName(file.Asset.FileName)
		}
		if _, err := normalizeHumanName(name); err != nil {
			result.Failed = append(result.Failed, batchFailure(item, err))
			continue
		}
		h := &model.VirtualHuman{UserID: userID, Name: name}
		img := &model.VirtualHumanImage{UserID: userID, AssetID: item.AssetID}
		filings := newFilings(img, targets)
		if err := s.repo.CreateHumanWithImageAndFilings(ctx, h, img, filings); errors.Is(err, repository.ErrDuplicate) {
			result.Failed = append(result.Failed, batchFailure(item, errcode.ErrVirtualHumanImageDup))
			continue
		} else if err != nil {
			return nil, err
		}
		humans = append(humans, *h)
		work = append(work, batchSubmitItem{img: img, row: filings, targets: targets, url: file.URL, name: name})
	}
	// 3. 并发提交方舟：单批最多 20 张，5 个并发，避免把上游接口打满，也不至于让请求等太久
	if err := s.submitConcurrently(ctx, work); err != nil {
		return nil, err
	}
	// 4. 组装视图：只取这批真人
	images, err := s.repo.ListImages(ctx, userID)
	if err != nil {
		return nil, err
	}
	filings, err := s.repo.ListFilings(ctx, userID)
	if err != nil {
		return nil, err
	}
	channelViews, err := s.filing.FilingChannels(ctx)
	if err != nil {
		return nil, err
	}
	views, err := s.buildViews(ctx, userID, humans, images, filings, channelViews)
	if err != nil {
		return nil, err
	}
	result.Items = views
	return result, nil
}

// batchSubmitConcurrency 是批量提交方舟的并发数。
const batchSubmitConcurrency = 5

// batchSubmitItem 是批量加入里已建好、等待提交备案的一张图。
type batchSubmitItem struct {
	img     *model.VirtualHumanImage
	row     []model.VirtualHumanImageFiling
	targets []provider.FilingTarget
	url     string
	name    string
}

// submitConcurrently 并发提交一批图片的备案，单张内的多个渠道按顺序提交。
// 每条备案只用它自己渠道的凭证与素材组（不同渠道的素材 ID 天然不同，不能混用）。
// 只有写库失败才返回错误；上游失败已逐条写进备案行。
func (s *VirtualHumanService) submitConcurrently(ctx context.Context, work []batchSubmitItem) error {
	if len(work) == 0 {
		return nil
	}
	sem := make(chan struct{}, batchSubmitConcurrency)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error
	for i := range work {
		wg.Add(1)
		go func(w batchSubmitItem) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := s.submitAll(ctx, w.img, w.row, w.targets, w.url, w.name); err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
			}
		}(work[i])
	}
	wg.Wait()
	return firstErr
}

// defaultHumanName 用素材文件名当真人名称：去掉扩展名和「_正面」这类后缀，只留第一段，最多 30 字。
func defaultHumanName(fileName string) string {
	name := strings.TrimSpace(fileName)
	if i := strings.LastIndex(name, "."); i > 0 {
		name = name[:i]
	}
	if fields := strings.FieldsFunc(name, func(r rune) bool { return r == '_' || r == '-' || r == ' ' }); len(fields) > 0 {
		name = fields[0]
	}
	runes := []rune(name)
	if len(runes) > model.MaxVirtualHumanNameLen {
		name = string(runes[:model.MaxVirtualHumanNameLen])
	}
	return name
}

// batchFailure 组装批量加入里的一条失败：素材 ID、名称与给用户看的原因。
func batchFailure(item model.BatchEnrollItem, err error) model.BatchEnrollFailure {
	msg := "加入失败"
	var e *errcode.Error
	if errors.As(err, &e) {
		if e.Msg != "" {
			msg = e.Msg
		}
	}
	return model.BatchEnrollFailure{AssetID: item.AssetID, Name: strings.TrimSpace(item.Name), Message: msg}
}
