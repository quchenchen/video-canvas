package service

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

type batchHistory int

const (
	batchNoHistory batchHistory = iota
	batchUserHistory
	batchAdminHistory
)

// FilingBatch 查询当前用户的批次进度和尝试记录。
func (s *VirtualHumanService) FilingBatch(ctx context.Context, userID, id uint64) (*FilingBatchView, error) {
	batch, err := s.loadFilingBatch(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	return s.filingBatchView(ctx, *batch, batchUserHistory)
}

// AdminFilingBatch 通过批次编号加载脱敏诊断。
func (s *VirtualHumanService) AdminFilingBatch(ctx context.Context, id uint64) (*FilingBatchView, error) {
	if s.batches == nil {
		return nil, errcode.ErrFilingBatchNotFound
	}
	batch, err := s.batches.GetAdminFilingBatch(ctx, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrFilingBatchNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.filingBatchView(ctx, *batch, batchAdminHistory)
}

// ListFilingBatchViews 分页返回当前用户的备案历史。
func (s *VirtualHumanService) ListFilingBatchViews(ctx context.Context, userID, before uint64, filter string) (*FilingBatchPage, error) {
	const pageSize = 20
	switch filter {
	case "", "all", "running", "attention", "finished":
	default:
		return nil, errcode.ErrInvalidParams.WithMsg("不支持这个备案筛选")
	}
	page := &FilingBatchPage{Items: []FilingBatchView{}}
	if s.batches == nil {
		return page, nil
	}
	rows, err := s.batches.ListFilingBatches(ctx, userID, before, pageSize+1, filter)
	if err != nil {
		return nil, err
	}
	if len(rows) > pageSize {
		page.Before = idcodec.ID(rows[pageSize-1].ID)
		rows = rows[:pageSize]
	}
	for _, row := range rows {
		view, err := s.filingBatchView(ctx, row, batchNoHistory)
		if err != nil {
			return nil, err
		}
		page.Items = append(page.Items, *view)
	}
	return page, nil
}

func (s *VirtualHumanService) loadFilingBatch(ctx context.Context, userID, id uint64) (*model.FilingBatch, error) {
	if s.batches == nil {
		return nil, errcode.ErrFilingBatchNotFound
	}
	batch, err := s.batches.GetFilingBatch(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrFilingBatchNotFound
	}
	return batch, err
}

func (s *VirtualHumanService) filingBatchView(ctx context.Context, batch model.FilingBatch, historyMode batchHistory) (*FilingBatchView, error) {
	items, err := s.batches.ListFilingBatchItems(ctx, batch.UserID, batch.ID)
	if err != nil {
		return nil, err
	}
	images, err := s.batches.ListFilingBatchImages(ctx, batch.UserID, batch.ID)
	if err != nil {
		return nil, err
	}
	byID := make(map[uint64][]model.VirtualHumanImage, len(images))
	for _, image := range images {
		byID[image.ID] = append(byID[image.ID], image)
	}
	history, err := s.filingEventViews(ctx, batch, historyMode)
	if err != nil {
		return nil, err
	}
	view := &FilingBatchView{ID: idcodec.ID(batch.ID), Mode: batch.Mode, Paused: batch.Paused, CreatedAt: batch.CreatedAt, Items: make([]FilingBatchItemView, 0, len(items))}
	now := s.now()
	for _, item := range items {
		jobs := byID[item.ImageID]
		if len(jobs) == 0 {
			view.Items = append(view.Items, makeFilingBatchItemView(batch, item, model.VirtualHumanImage{}, history[item.ImageID], now))
		}
		for _, job := range jobs {
			events := filterFilingEvents(history[item.ImageID], job.ChannelKey)
			view.Items = append(view.Items, makeFilingBatchItemView(batch, item, job, events, now))
		}
	}
	return view, nil
}

func (s *VirtualHumanService) filingEventViews(ctx context.Context, batch model.FilingBatch, mode batchHistory) (map[uint64][]FilingBatchEventView, error) {
	if mode == batchNoHistory {
		return nil, nil
	}
	rows, err := s.batches.ListFilingBatchEvents(ctx, batch.UserID, batch.ID, mode == batchAdminHistory)
	history := make(map[uint64][]FilingBatchEventView)
	for _, row := range rows {
		view := FilingBatchEventView{Channel: row.Channel, Phase: row.Phase, Attempt: row.Attempt, Code: row.Code,
			RequestID: row.RequestID, Message: row.Message, CreatedAt: row.CreatedAt, NextAt: row.NextAt}
		if mode == batchAdminHistory && row.Action != "" {
			view.Action, view.DurationMS, view.HTTPStatus = row.Action, &row.DurationMS, row.HTTPStatus
		}
		history[row.ImageID] = append(history[row.ImageID], view)
	}
	return history, err
}

func filterFilingEvents(events []FilingBatchEventView, channel string) []FilingBatchEventView {
	var selected []FilingBatchEventView
	for _, event := range events {
		if event.Channel == channel || event.Channel == "" {
			selected = append(selected, event)
		}
	}
	return selected
}

func makeFilingBatchItemView(batch model.FilingBatch, item model.FilingBatchItem, image model.VirtualHumanImage, events []FilingBatchEventView, now time.Time) FilingBatchItemView {
	view := FilingBatchItemView{AssetID: item.AssetID, Channel: image.ChannelKey, Name: item.Name, HumanID: idcodec.ID(item.HumanID), ImageID: idcodec.ID(item.ImageID), Reason: item.Reason, Events: events}
	switch {
	case item.ImageID == 0:
		view.State = "skipped"
	case image.ID == 0:
		view.State = "removed"
	default:
		status := filingImageView(image, nil)
		view.State, view.NextAt, view.UpdatedAt, view.Diagnostic = filingBatchState(batch, image), status.NextAt, &image.UpdatedAt, status.Diagnostic
		view.Phase = image.FilingPhase
		if !image.CreatedAt.IsZero() {
			end := now
			if image.Status != model.FilingPending {
				end = image.UpdatedAt
				if image.FilingFinishedAt != nil {
					end = *image.FilingFinishedAt
				}
			}
			elapsed := max(0, end.Sub(image.CreatedAt).Milliseconds())
			view.ElapsedMS = &elapsed
		}
		view.CanRetry = batchRetryable(image)
		view.CanReplace = image.Status == model.FilingFailed && image.FilingCount <= 1
		view.CanRefresh = status.CanRefresh
	}
	return view
}

func filingBatchState(batch model.FilingBatch, image model.VirtualHumanImage) string {
	if image.Status != model.FilingPending {
		return image.Status
	}
	if image.FilingPhase != model.FilingQueued {
		return image.FilingPhase
	}
	if batch.Paused {
		return "paused"
	}
	if image.FilingAttempts > 0 {
		return "retrying"
	}
	return "queued"
}

// ActOnFilingBatch 应用可执行的批量操作并返回当前进度。
func (s *VirtualHumanService) ActOnFilingBatch(ctx context.Context, userID, id uint64, action string) (*FilingBatchView, error) {
	batch, err := s.loadFilingBatch(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	switch action {
	case "pause", "resume":
		err = s.markBatchPaused(ctx, userID, id, action == "pause")
		batch.Paused = action == "pause"
	case "retry", "refresh":
		err = s.actOnBatchItems(ctx, *batch, action)
	default:
		err = errcode.ErrInvalidParams.WithMsg("不支持这个备案操作")
	}
	if err != nil {
		return nil, err
	}
	return s.filingBatchView(ctx, *batch, batchUserHistory)
}

func (s *VirtualHumanService) actOnBatchItems(ctx context.Context, batch model.FilingBatch, action string) error {
	images, err := s.batches.ListFilingBatchImages(ctx, batch.UserID, batch.ID)
	if err != nil {
		return err
	}
	var firstErr error
	for _, image := range images {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if action == "refresh" {
			err = s.refreshFilingResult(ctx, &image)
		} else if batchRetryable(image) {
			err = s.retryBatchImage(ctx, &image)
		} else {
			continue
		}
		if firstErr == nil && err != nil {
			firstErr = err
		}
	}
	return firstErr
}

func (s *VirtualHumanService) retryBatchImage(ctx context.Context, image *model.VirtualHumanImage) error {
	target, err := filingTargetFor(ctx, s.filing, image.ChannelKey)
	if err != nil {
		return err
	}
	if target == nil {
		return errcode.ErrFilingNotConfigured
	}
	return s.restartFilingWithTarget(ctx, image, target)
}

// FilingBatchFailureReport 返回可用表格应用打开的失败清单。
func FilingBatchFailureReport(batch *FilingBatchView) string {
	var report strings.Builder
	report.WriteString("真人\t素材编号\t渠道\t状态\t原因\t诊断编号\n")
	for _, item := range batch.Items {
		if item.State != "failed" && item.State != "confirmation_pending" && item.State != "skipped" && !item.CanRefresh {
			continue
		}
		appendFilingReportLine(&report, item)
	}
	return report.String()
}

func appendFilingReportLine(report *strings.Builder, item FilingBatchItemView) {
	reason, reference := item.Reason, ""
	if item.Diagnostic != nil {
		reason, reference = item.Diagnostic.Message, item.Diagnostic.ReferenceID
	}
	fields := []string{item.Name, strconv.FormatUint(item.AssetID, 10), item.Channel, item.State, reason, reference}
	for index, value := range fields {
		value = strings.NewReplacer("\r", " ", "\n", " ", "\t", " ").Replace(value)
		if trimmed := strings.TrimSpace(value); trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
			value = "'" + value
		}
		fields[index] = value
	}
	report.WriteString(strings.Join(fields, "\t") + "\n")
}
