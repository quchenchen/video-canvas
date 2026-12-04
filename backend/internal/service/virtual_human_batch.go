package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

// FilingBatchStore 持久化批次、逐图结果和诊断历史。
type FilingBatchStore interface {
	FindFilingBatch(context.Context, uint64, string) (*model.FilingBatch, error)
	CommitFilingBatch(context.Context, model.FilingBatchWrite) (*model.FilingBatch, error)
	GetFilingBatch(context.Context, uint64, uint64) (*model.FilingBatch, error)
	GetAdminFilingBatch(context.Context, uint64) (*model.FilingBatch, error)
	ListFilingBatches(context.Context, uint64, uint64, int, string) ([]model.FilingBatch, error)
	ListFilingBatchItems(context.Context, uint64, uint64) ([]model.FilingBatchItem, error)
	ListFilingBatchImages(context.Context, uint64, uint64) ([]model.VirtualHumanImage, error)
	ListFilingBatchEvents(context.Context, uint64, uint64, bool) ([]model.FilingBatchEvent, error)
	SetFilingBatchPaused(context.Context, uint64, uint64, bool) error
	FilingChannelStats(context.Context) ([]model.FilingChannelStats, error)
}

// FilingBatchRequest 接收选定图片及其归属方式。
type FilingBatchRequest struct {
	Channels   []string                 `json:"channels,omitempty" binding:"max=16,dive,required,max=64"`
	RequestKey string                   `json:"request_key" binding:"max=80"`
	Mode       string                   `json:"mode" binding:"required,oneof=each new existing"`
	HumanID    idcodec.ID               `json:"human_id"`
	Name       string                   `json:"name" binding:"max=120"`
	Items      []FilingBatchRequestItem `json:"items" binding:"required,min=1,max=20,dive"`
}

// FilingBatchRequestItem 描述选定的图片和用户确认结果。
type FilingBatchRequestItem struct {
	AssetID    uint64 `json:"asset_id" binding:"required"`
	Name       string `json:"name" binding:"max=120"`
	Skip       bool   `json:"skip"`
	SkipReason string `json:"skip_reason,omitempty" binding:"omitempty,oneof=image_limit human_limit"`
}

// FilingBatchItemView 提供单图进度和可执行的恢复动作。
type FilingBatchItemView struct {
	AssetID    uint64                  `json:"asset_id,string"`
	Channel    string                  `json:"channel,omitempty"`
	ImageID    idcodec.ID              `json:"image_id,omitempty"`
	HumanID    idcodec.ID              `json:"human_id,omitempty"`
	Name       string                  `json:"name"`
	Reason     string                  `json:"reason,omitempty"`
	State      string                  `json:"state"`
	Phase      string                  `json:"phase,omitempty"`
	ElapsedMS  *int64                  `json:"elapsed_ms,omitempty"`
	CanRetry   bool                    `json:"can_retry,omitempty"`
	CanReplace bool                    `json:"can_replace"`
	CanRefresh bool                    `json:"can_refresh,omitempty"`
	NextAt     *time.Time              `json:"next_at,omitempty"`
	UpdatedAt  *time.Time              `json:"updated_at,omitempty"`
	Diagnostic *model.FilingDiagnostic `json:"diagnostic,omitempty"`
	Events     []FilingBatchEventView  `json:"events,omitempty"`
}

// FilingBatchEventView 是可向用户展示的脱敏尝试记录。
type FilingBatchEventView struct {
	Channel    string     `json:"channel,omitempty"`
	Phase      string     `json:"phase"`
	Attempt    int        `json:"attempt"`
	Code       string     `json:"code,omitempty"`
	RequestID  string     `json:"request_id,omitempty"`
	Message    string     `json:"message,omitempty"`
	NextAt     *time.Time `json:"next_at,omitempty"`
	Action     string     `json:"action,omitempty"`
	DurationMS *int64     `json:"duration_ms,omitempty"`
	HTTPStatus int        `json:"http_status,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

// FilingBatchView 提供批次详情及逐图结果。
type FilingBatchView struct {
	ID        idcodec.ID            `json:"id"`
	Mode      string                `json:"mode"`
	Paused    bool                  `json:"paused"`
	CreatedAt time.Time             `json:"created_at"`
	Items     []FilingBatchItemView `json:"items"`
}

// FilingBatchPage 返回备案记录及下一页游标。
type FilingBatchPage struct {
	Items  []FilingBatchView `json:"items"`
	Before idcodec.ID        `json:"before,omitempty"`
}

// PreviewFilingBatch 按当前素材和容量给出逐图预检结果。
func (s *VirtualHumanService) PreviewFilingBatch(ctx context.Context, userID uint64, request FilingBatchRequest) ([]FilingBatchItemView, error) {
	input, views, err := s.planFilingBatch(ctx, userID, request)
	if err != nil {
		return nil, err
	}
	return s.previewFilingCapacity(ctx, input, views)
}

// SubmitFilingBatch 幂等登记批次和可提交的单图任务。
func (s *VirtualHumanService) SubmitFilingBatch(ctx context.Context, userID uint64, request FilingBatchRequest) (*FilingBatchView, error) {
	if s.batches == nil || s.workflow == nil {
		return nil, errcode.ErrFilingNotConfigured
	}
	if strings.TrimSpace(request.RequestKey) == "" {
		return nil, errcode.ErrInvalidParams.WithMsg("缺少提交编号")
	}
	payload, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(payload)
	hash := hex.EncodeToString(digest[:])
	prior, err := s.batches.FindFilingBatch(ctx, userID, request.RequestKey)
	if err == nil {
		if prior.RequestHash != hash {
			return nil, errcode.ErrFilingBatchRequestConflict
		}
		return s.filingBatchView(ctx, *prior, batchUserHistory)
	}
	if !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	input, _, err := s.planFilingBatch(ctx, userID, request)
	if err != nil {
		return nil, err
	}
	input.RequestHash = hash
	batch, err := s.batches.CommitFilingBatch(ctx, input)
	if errors.Is(err, repository.ErrDuplicate) {
		return nil, errcode.ErrFilingBatchRequestConflict
	}
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrVirtualHumanNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.filingBatchView(ctx, *batch, batchUserHistory)
}

func (s *VirtualHumanService) planFilingBatch(ctx context.Context, userID uint64, request FilingBatchRequest) (model.FilingBatchWrite, []FilingBatchItemView, error) {
	input := model.FilingBatchWrite{UserID: userID, RequestKey: request.RequestKey, Mode: request.Mode, HumanID: uint64(request.HumanID), Name: strings.TrimSpace(request.Name)}
	if s.batches == nil || s.workflow == nil {
		return input, nil, errcode.ErrFilingNotConfigured
	}
	if err := s.validateBatchDestination(ctx, &input, len(request.Items)); err != nil {
		return input, nil, err
	}
	targets, err := s.selectedFilingTargets(ctx, request.Channels)
	if err != nil {
		return input, nil, err
	}
	assets, enrolled, err := s.filingBatchSources(ctx, userID, request.Items)
	if err != nil {
		return input, nil, err
	}
	views := make([]FilingBatchItemView, 0, len(request.Items))
	seen := make(map[uint64]bool, len(request.Items))
	for _, row := range request.Items {
		entry, view := planFilingBatchItem(input, row, assets[row.AssetID], enrolled[row.AssetID], seen[row.AssetID])
		seen[row.AssetID] = true
		if view.State == "ready" {
			entry.Image = &model.VirtualHumanImage{UserID: userID, AssetID: row.AssetID, Status: model.FilingPending, ChannelKey: targets[0].ChannelKey}
			s.queueImageFilings(entry.Image, targets)
		}
		input.Entries = append(input.Entries, entry)
		views = append(views, view)
	}
	return input, views, nil
}

func (s *VirtualHumanService) validateBatchDestination(ctx context.Context, input *model.FilingBatchWrite, size int) error {
	if size < 1 || size > model.MaxFilingBatchSize {
		return errcode.ErrInvalidParams.WithMsg("每批请选择 1 至 20 张图片")
	}
	switch input.Mode {
	case model.FilingBatchEach:
		return nil
	case model.FilingBatchExisting:
		human, err := s.loadHuman(ctx, input.UserID, input.HumanID)
		if err == nil {
			input.Name = human.Name
		}
		return err
	case model.FilingBatchNew:
		_, err := normalizeHumanName(input.Name)
		return err
	default:
		return errcode.ErrInvalidParams.WithMsg("请选择图片归属方式")
	}
}

func (s *VirtualHumanService) filingBatchSources(ctx context.Context, userID uint64, items []FilingBatchRequestItem) (map[uint64]model.Asset, map[uint64]model.VirtualHumanImage, error) {
	ids := make([]uint64, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.AssetID)
	}
	rows, err := s.assetRows.ListByIDs(ctx, ids)
	if err != nil {
		return nil, nil, err
	}
	assets := make(map[uint64]model.Asset)
	for _, row := range rows {
		if row.UserID == userID {
			assets[row.ID] = row
		}
	}
	images, err := s.repo.ListImages(ctx, userID)
	enrolled := make(map[uint64]model.VirtualHumanImage, len(images))
	for _, image := range images {
		enrolled[image.AssetID] = image
	}
	return assets, enrolled, err
}

func planFilingBatchItem(input model.FilingBatchWrite, row FilingBatchRequestItem, asset model.Asset, prior model.VirtualHumanImage, duplicate bool) (model.FilingBatchWriteItem, FilingBatchItemView) {
	name := input.Name
	if input.Mode == model.FilingBatchEach {
		name = strings.TrimSpace(row.Name)
	}
	reason := batchItemReason(row, asset, prior, duplicate, name)
	entry := model.FilingBatchWriteItem{AssetID: row.AssetID, HumanID: prior.HumanID, Name: name, Reason: reason}
	view := FilingBatchItemView{AssetID: row.AssetID, Name: name, Reason: reason, State: "ready", HumanID: idcodec.ID(prior.HumanID), ImageID: idcodec.ID(prior.ID)}
	if reason != "" {
		view.State = "skipped"
	}
	return entry, view
}

func batchItemReason(row FilingBatchRequestItem, asset model.Asset, prior model.VirtualHumanImage, duplicate bool, name string) string {
	switch {
	case duplicate:
		return "duplicate_selected"
	case prior.ID != 0 && prior.Status == model.FilingPending:
		return "already_pending"
	case prior.ID != 0:
		return "already_enrolled"
	case asset.ID == 0:
		return "asset_missing"
	case asset.Kind != "image":
		return "image_only"
	}
	if _, err := normalizeHumanName(name); err != nil {
		return "invalid_name"
	}
	if err := checkFilingImage(&asset); err != nil {
		var invalid *errcode.Error
		if errors.As(err, &invalid) {
			return invalid.Msg
		}
		return "invalid_image"
	}
	if row.Skip {
		if row.SkipReason == "image_limit" || row.SkipReason == "human_limit" {
			return row.SkipReason
		}
		return "excluded"
	}
	return ""
}

func (s *VirtualHumanService) previewFilingCapacity(ctx context.Context, input model.FilingBatchWrite, views []FilingBatchItemView) ([]FilingBatchItemView, error) {
	remaining, reason := model.MaxVirtualHumanImages, "image_limit"
	if input.Mode == model.FilingBatchExisting {
		images, err := s.repo.ListImagesByHuman(ctx, input.UserID, input.HumanID)
		if err != nil {
			return nil, err
		}
		remaining -= len(images)
	} else {
		count, err := s.repo.CountHumans(ctx, input.UserID)
		if err != nil {
			return nil, err
		}
		if input.Mode == model.FilingBatchEach {
			remaining = model.MaxVirtualHumans - int(count)
			reason = "human_limit"
		} else if count >= model.MaxVirtualHumans {
			remaining = 0
			reason = "human_limit"
		}
	}
	for index := range views {
		if views[index].State != "ready" {
			continue
		}
		if remaining <= 0 {
			views[index].State, views[index].Reason = "skipped", reason
		}
		remaining--
	}
	return views, nil
}

func (s *VirtualHumanService) markBatchPaused(ctx context.Context, userID, id uint64, paused bool) error {
	if s.batches == nil {
		return errcode.ErrFilingBatchNotFound
	}
	err := s.batches.SetFilingBatchPaused(ctx, userID, id, paused)
	if errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrFilingBatchNotFound
	}
	return err
}

// AdminFilingChannelStats 返回渠道的备案状态统计。
func (s *VirtualHumanService) AdminFilingChannelStats(ctx context.Context) ([]model.FilingChannelStats, error) {
	if s.batches == nil {
		return []model.FilingChannelStats{}, nil
	}
	rows, err := s.batches.FilingChannelStats(ctx)
	if rows == nil {
		rows = []model.FilingChannelStats{}
	}
	return rows, err
}

func batchRetryable(image model.VirtualHumanImage) bool {
	return image.Status == model.FilingFailed && image.FilingCanRetry
}
