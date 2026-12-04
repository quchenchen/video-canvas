package service

import (
	"context"
	"crypto/rand"
	"errors"
	"math/big"
	"strings"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// FilingWorkStore 持久化备案任务和状态版本。
type FilingWorkStore interface {
	DueFilings(context.Context, time.Time, int) ([]model.VirtualHumanImage, error)
	SaveFiling(context.Context, *model.VirtualHumanImage, bool) (bool, error)
}

// FilingWorkClient 查询方舟素材组、处理状态和提交结果。
type FilingWorkClient interface {
	FilingGroupReader
	GetAssetDetail(context.Context, provider.FilingTarget, string) (provider.FilingAssetDetail, error)
	FindAsset(context.Context, provider.FilingTarget, string, string) (string, error)
}

// FilingWorkflow 提供后台备案任务的依赖。
type FilingWorkflow struct {
	Store          FilingWorkStore
	Client         FilingWorkClient
	LoadTargetKeys func(context.Context, *provider.FilingTarget) error
}

const (
	filingWorkTimeout         = 45 * time.Second
	filingLease               = 75 * time.Second
	filingReconcileLimit      = 10 * time.Minute
	filingProcessingReadLimit = 10 * time.Minute
	filingMaxAttempts         = 3
)

func (s *VirtualHumanService) queueFiling(img *model.VirtualHumanImage, target *provider.FilingTarget) {
	if s.workflow == nil {
		return
	}
	now := s.now()
	img.FilingWork = model.FilingWork{
		FilingBatchID: img.FilingBatchID, FilingPaused: img.FilingPaused,
		FilingRevision: img.FilingRevision, FilingPhase: model.FilingQueued, FilingNextAt: &now,
		FilingName: "vc-portrait-" + rand.Text(), FilingBaseURL: target.BaseURL,
		FilingGroupID: target.GroupID, FilingProject: target.ProjectName,
	}
	img.ChannelKey, img.ArkAssetID, img.Status, img.Error = target.ChannelKey, "", model.FilingPending, ""
}

// RunFiling 扫描待处理的备案任务，直到服务退出。
func (s *VirtualHumanService) RunFiling(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if err := s.ProcessDueFilings(ctx); err != nil && ctx.Err() == nil {
			logger.Warn("处理人像备案队列失败", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// ProcessDueFilings 处理一批到期任务。
func (s *VirtualHumanService) ProcessDueFilings(ctx context.Context) error {
	rows, err := s.workflow.Store.DueFilings(ctx, s.now(), 12)
	if err != nil {
		return err
	}
	for index := range rows {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		workCtx, cancel := context.WithTimeout(ctx, filingWorkTimeout)
		err := s.processFiling(workCtx, &rows[index])
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Warn("处理人像备案记录失败", zap.Uint64("image_id", rows[index].ID), zap.Error(err))
		}
	}
	return nil
}

func (s *VirtualHumanService) processFiling(ctx context.Context, img *model.VirtualHumanImage) error {
	switch img.FilingPhase {
	case model.FilingSending:
		s.markFilingUncertain(img, nil)
	case model.FilingQueued:
		return s.sendFiling(ctx, img)
	case model.FilingUncertain, model.FilingProcessing:
		return s.readFiling(ctx, img)
	default:
		return nil
	}
	_, err := s.workflow.Store.SaveFiling(ctx, img, false)
	return err
}

func (s *VirtualHumanService) sendFiling(ctx context.Context, img *model.VirtualHumanImage) error {
	target, file, err := s.prepareFilingFor(ctx, img.UserID, img.AssetID, img.ChannelKey)
	if err != nil {
		return s.finishSubmission(ctx, img, "", &provider.FilingError{Code: "ConfigurationOrImage", Action: "CreateAsset"})
	}
	if !sameFilingTarget(img, target) {
		return s.finishSubmission(ctx, img, "", &provider.FilingError{Code: "GroupMismatch", Action: "CreateAsset"})
	}
	requestStarted := time.Now()
	group, err := s.workflow.Client.GetAssetGroup(ctx, *target)
	recordFilingProviderCall(img, "GetAssetGroup", requestStarted, err, "", group.RequestID)
	if err != nil {
		persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return s.finishPreflight(persistCtx, img, err)
	}
	if group.Type != "AIGC" && group.Type != "LivenessFace" {
		return s.finishSubmission(ctx, img, "", &provider.FilingError{Code: "UnsupportedGroupType", RequestID: group.RequestID, Action: "GetAssetGroup"})
	}
	img.FilingGroupType = group.Type
	img.FilingPhase = model.FilingSending
	img.FilingAttempts++
	started, leaseEnd := s.now(), s.now().Add(filingLease)
	img.FilingNextAt, img.FilingStartedAt = &leaseEnd, &started
	claimed, err := s.workflow.Store.SaveFiling(ctx, img, false)
	if err != nil || !claimed {
		return err
	}
	img.FilingProviderCalls = nil
	requestStarted = time.Now()
	assetID, submitErr := s.client.CreateAsset(ctx, *target, file.URL, img.FilingName)
	recordFilingProviderCall(img, "CreateAsset", requestStarted, submitErr, "", "")
	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return s.finishSubmission(persistCtx, img, assetID, submitErr)
}

func (s *VirtualHumanService) finishPreflight(ctx context.Context, img *model.VirtualHumanImage, failure error) error {
	var upstream *provider.FilingError
	if errors.As(failure, &upstream) {
		copyErr := *upstream
		copyErr.Uncertain = false
		img.FilingAttempts++
		return s.finishSubmission(ctx, img, "", &copyErr)
	}
	return s.finishSubmission(ctx, img, "", failure)
}

func sameFilingTarget(img *model.VirtualHumanImage, target *provider.FilingTarget) bool {
	return img.ChannelKey == target.ChannelKey && img.FilingGroupID == target.GroupID && img.FilingProject == target.ProjectName &&
		provider.FilingSiteFor(img.FilingBaseURL).Name == provider.FilingSiteFor(target.BaseURL).Name
}

func (s *VirtualHumanService) finishSubmission(ctx context.Context, img *model.VirtualHumanImage, assetID string, failure error) error {
	var upstream *provider.FilingError
	switch {
	case failure == nil && assetID != "":
		s.markProcessing(img, assetID)
	case errors.As(failure, &upstream) && upstream.Uncertain:
		s.markFilingUncertain(img, failure)
	case s.scheduleFilingRetry(img, upstream):
		img.FilingPhase = model.FilingQueued
		setFilingDiagnostic(img, filingDiagnostic(failure, "方舟暂时无法接收请求，稍后自动重试"))
	default:
		img.Status, img.FilingPhase, img.FilingNextAt = model.FilingFailed, model.FilingSubmissionFailed, nil
		img.FilingCanRetry = upstream != nil && upstream.Retry
		setFilingDiagnostic(img, filingDiagnostic(failure, "提交方舟失败，请核对配置或联系管理员"))
	}
	_, err := s.workflow.Store.SaveFiling(ctx, img, false)
	return err
}

func (s *VirtualHumanService) scheduleFilingRetry(img *model.VirtualHumanImage, err *provider.FilingError) bool {
	if err == nil || !err.Retry || img.FilingAttempts >= filingMaxAttempts || err.Delay > filingReconcileLimit {
		return false
	}
	backoff := (5 * time.Second) << max(0, img.FilingAttempts-1)
	if jitter, randomErr := rand.Int(rand.Reader, big.NewInt(2000)); randomErr == nil {
		backoff += time.Duration(jitter.Int64()) * time.Millisecond
	}
	next := s.now().Add(max(backoff, err.Delay))
	img.FilingNextAt = &next
	return true
}

func (s *VirtualHumanService) markFilingUncertain(img *model.VirtualHumanImage, failure error) {
	img.FilingPhase = model.FilingUncertain
	next := s.now()
	img.FilingNextAt = &next
	setFilingDiagnostic(img, filingDiagnostic(failure, "方舟可能已收到图片，正在查询结果"))
}

func (s *VirtualHumanService) markProcessing(img *model.VirtualHumanImage, assetID string) {
	img.ArkAssetID, img.FilingPhase = assetID, model.FilingProcessing
	started := s.now()
	next := started.Add(3 * time.Second)
	img.FilingNextAt, img.FilingStartedAt = &next, &started
	setFilingDiagnostic(img, &model.FilingDiagnostic{})
}

func (s *VirtualHumanService) readFiling(ctx context.Context, img *model.VirtualHumanImage) error {
	now := s.now()
	if img.FilingStartedAt == nil {
		img.FilingStartedAt = &now
	}
	elapsed := now.Sub(*img.FilingStartedAt)
	if img.FilingPhase == model.FilingUncertain && elapsed >= filingReconcileLimit {
		img.FilingNextAt, img.Error = nil, "等待管理员确认方舟是否已收到图片，可再次查询"
	} else if img.FilingPhase == model.FilingProcessing && elapsed >= filingProcessingReadLimit {
		img.FilingNextAt, img.Error = nil, "方舟处理结果尚未返回，可再次查询"
	} else {
		s.queryFiling(ctx, img)
	}
	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := s.workflow.Store.SaveFiling(persistCtx, img, false)
	return err
}

func (s *VirtualHumanService) queryFiling(ctx context.Context, img *model.VirtualHumanImage) {
	target := provider.FilingTarget{ChannelKey: img.ChannelKey, BaseURL: img.FilingBaseURL, GroupID: img.FilingGroupID, ProjectName: img.FilingProject}
	if err := s.workflow.LoadTargetKeys(ctx, &target); err != nil || target.AccessKey == "" || target.SecretKey == "" {
		s.scheduleFilingRead(img, nil, "无法查询原素材组，请联系管理员检查渠道凭证")
		return
	}
	if img.FilingPhase == model.FilingUncertain {
		requestStarted := time.Now()
		id, err := s.workflow.Client.FindAsset(ctx, target, img.FilingGroupType, img.FilingName)
		recordFilingProviderCall(img, "ListAssets", requestStarted, err, "", "")
		if err == nil && id != "" {
			s.markProcessing(img, id)
			return
		}
		s.scheduleFilingRead(img, err, "等待方舟确认提交结果")
		return
	}
	s.pollFiling(ctx, img, target)
}

func (s *VirtualHumanService) pollFiling(ctx context.Context, img *model.VirtualHumanImage, target provider.FilingTarget) {
	requestStarted := time.Now()
	detail, err := s.workflow.Client.GetAssetDetail(ctx, target, img.ArkAssetID)
	recordFilingProviderCall(img, "GetAsset", requestStarted, err, detail.Code, detail.RequestID)
	if err != nil {
		s.scheduleFilingRead(img, err, "暂时无法查询方舟状态，稍后自动刷新")
		return
	}
	switch detail.Status {
	case provider.FilingAssetActive:
		img.Status, img.FilingPhase, img.FilingNextAt = model.FilingActive, model.FilingActive, nil
		setFilingDiagnostic(img, &model.FilingDiagnostic{})
	case provider.FilingAssetFailed:
		img.Status, img.FilingPhase, img.FilingNextAt = model.FilingFailed, model.FilingProcessingFailed, nil
		fallback := "方舟处理素材失败，请检查图片或联系管理员"
		setFilingDiagnostic(img, &model.FilingDiagnostic{Code: detail.Code, RequestID: detail.RequestID, Message: filingMessage(detail.Code, 0, fallback)})
	default:
		s.scheduleFilingRead(img, nil, "")
	}
}

func recordFilingProviderCall(img *model.VirtualHumanImage, action string, started time.Time, err error, code, requestID string) {
	call := model.FilingProviderCall{Action: action, DurationMS: time.Since(started).Milliseconds(), Code: code, RequestID: requestID}
	var upstream *provider.FilingError
	if errors.As(err, &upstream) {
		call.Code, call.RequestID, call.HTTPStatus = upstream.Code, upstream.RequestID, upstream.HTTP
	}
	img.FilingProviderCalls = append(img.FilingProviderCalls, call)
}

func (s *VirtualHumanService) scheduleFilingRead(img *model.VirtualHumanImage, failure error, message string) {
	next := s.now().Add(15 * time.Second)
	img.FilingNextAt = &next
	if failure != nil {
		if img.FilingPhase == model.FilingUncertain && (img.FilingRequestID != "" || img.FilingCode != "") {
			img.Error = filingDiagnostic(failure, message).Message
			return
		}
		setFilingDiagnostic(img, filingDiagnostic(failure, message))
		return
	}
	img.Error = message
	if message == "" {
		img.FilingCode, img.FilingRequestID = "", ""
	}
}

func setFilingDiagnostic(img *model.VirtualHumanImage, diagnostic *model.FilingDiagnostic) {
	img.FilingCode, img.FilingRequestID, img.Error = diagnostic.Code, diagnostic.RequestID, diagnostic.Message
}

func filingImageView(img model.VirtualHumanImage, asset *model.AssetView) model.VirtualHumanImageView {
	view := singleFilingImageView(img, asset)
	for _, job := range img.Filings {
		channelView := singleFilingImageView(job, nil)
		view.Filings = append(view.Filings, model.VirtualHumanChannelFilingView{
			Channel: job.ChannelKey, Site: filingJobSite(job), Status: channelView.Status, Phase: channelView.Phase,
			Error: channelView.Error, Diagnostic: channelView.Diagnostic, NextAt: channelView.NextAt, CanRefresh: channelView.CanRefresh,
		})
		if job.Status == model.FilingActive || job.Status == model.FilingPending && view.Status == model.FilingFailed {
			view.Status, view.Phase, view.Error, view.Diagnostic = channelView.Status, channelView.Phase, channelView.Error, channelView.Diagnostic
			view.NextAt, view.CanRefresh = channelView.NextAt, channelView.CanRefresh
		}
	}
	return view
}

func filingJobSite(job model.VirtualHumanImage) string {
	if job.FilingBaseURL == "" {
		return ""
	}
	return provider.FilingSiteFor(job.FilingBaseURL).Name
}

func singleFilingImageView(img model.VirtualHumanImage, asset *model.AssetView) model.VirtualHumanImageView {
	view := model.VirtualHumanImageView{ID: idcodec.ID(img.ID), Asset: asset, Status: img.Status, Error: img.Error, Phase: img.FilingPhase, CanRefresh: canRefreshFiling(img)}
	if view.Phase == model.FilingSending {
		view.Phase = model.FilingQueued
	}
	if img.FilingPaused && img.FilingPhase == model.FilingQueued {
		view.Phase = model.FilingPaused
	}
	if view.Phase == model.FilingQueued && img.FilingPhase != model.FilingSending && img.FilingAttempts > 0 || view.Phase == model.FilingUncertain || view.Phase == model.FilingProcessing {
		view.NextAt = img.FilingNextAt
	}
	if img.Error != "" && img.FilingName != "" {
		view.Diagnostic = &model.FilingDiagnostic{Code: img.FilingCode, RequestID: img.FilingRequestID, Message: img.Error,
			ReferenceID: idcodec.Encode(img.ID) + " / " + img.FilingName}
	}
	return view
}

// RefreshFilingImage 继续查询已暂停的提交结果。
func (s *VirtualHumanService) RefreshFilingImage(ctx context.Context, userID, imageID uint64, channels ...string) (*model.VirtualHumanView, error) {
	img, err := s.loadImage(ctx, userID, imageID)
	if err != nil {
		return nil, err
	}
	for _, job := range imageFilingJobs(*img) {
		if len(channels) > 0 && channels[0] != "" && job.ChannelKey != channels[0] {
			continue
		}
		if err := s.refreshFilingResult(ctx, &job); err != nil {
			return nil, err
		}
	}
	return s.humanView(ctx, userID, img.HumanID)
}

func (s *VirtualHumanService) refreshFilingResult(ctx context.Context, img *model.VirtualHumanImage) error {
	if s.workflow == nil || !canRefreshFiling(*img) {
		return nil
	}
	now := s.now()
	img.FilingStartedAt, img.FilingNextAt = &now, &now
	_, err := s.workflow.Store.SaveFiling(ctx, img, false)
	return err
}

func canRefreshFiling(img model.VirtualHumanImage) bool {
	return img.FilingNextAt == nil && (img.FilingPhase == model.FilingUncertain || img.FilingPhase == model.FilingProcessing)
}

func filingBusyError() error {
	return errcode.ErrVirtualHumanRetryInvalid.WithMsg("本次备案尚未确认结果，请先查询方舟状态")
}

func (s *VirtualHumanService) restartFiling(ctx context.Context, img *model.VirtualHumanImage) (*model.VirtualHumanView, error) {
	target, _, err := s.prepareFilingFor(ctx, img.UserID, img.AssetID, img.ChannelKey)
	if err != nil {
		return nil, err
	}
	if err := s.restartFilingWithTarget(ctx, img, target); err != nil {
		return nil, err
	}
	return s.humanView(ctx, img.UserID, img.HumanID)
}

func (s *VirtualHumanService) restartFilingWithTarget(ctx context.Context, img *model.VirtualHumanImage, target *provider.FilingTarget) error {
	s.queueFiling(img, target)
	_, err := s.workflow.Store.SaveFiling(ctx, img, true)
	return err
}

// ReplaceFailedFilingImage 换图并保留真人名额及旧备案诊断。
func (s *VirtualHumanService) ReplaceFailedFilingImage(ctx context.Context, userID, imageID, assetID uint64) (*model.VirtualHumanView, error) {
	if s.workflow == nil {
		return nil, errcode.ErrFilingNotConfigured
	}
	image, err := s.loadImage(ctx, userID, imageID)
	if err != nil {
		return nil, err
	}
	if len(image.Filings) > 1 || image.Status != model.FilingFailed || image.AssetID == assetID {
		return nil, errcode.ErrVirtualHumanRetryInvalid.WithMsg("请选择一张新图片替换备案失败的图片")
	}
	target, _, err := s.prepareFilingFor(ctx, userID, assetID, image.ChannelKey)
	if err != nil {
		return nil, err
	}
	image.AssetID = assetID
	s.queueFiling(image, target)
	saved, err := s.workflow.Store.SaveFiling(ctx, image, true)
	if errors.Is(err, repository.ErrDuplicate) {
		return nil, errcode.ErrVirtualHumanImageDup
	}
	if errors.Is(err, repository.ErrFilingChanged) {
		return nil, filingRemovalError(err)
	}
	if err != nil {
		return nil, err
	}
	if !saved {
		return nil, errcode.ErrVirtualHumanRetryInvalid.WithMsg("备案记录已变化，请重新查看")
	}
	return s.humanView(ctx, userID, image.HumanID)
}

func checkFilingImage(asset *model.Asset) error {
	switch strings.ToLower(strings.TrimSpace(strings.SplitN(asset.MimeType, ";", 2)[0])) {
	case "", "application/octet-stream", "image/jpeg", "image/jpg", "image/png", "image/webp", "image/tiff", "image/gif", "image/heic", "image/heif":
	default:
		return errcode.ErrVirtualHumanInvalid.WithMsg("请改用 JPEG、PNG、WebP、TIFF、GIF、HEIC 或 HEIF 图片")
	}
	if asset.ByteSize >= 30_000_000 {
		return errcode.ErrVirtualHumanInvalid.WithMsg("请选择小于 30 MB 的图片")
	}
	if asset.Width > 0 && asset.Height > 0 {
		ratio := float64(asset.Width) / float64(asset.Height)
		if min(asset.Width, asset.Height) <= 300 || max(asset.Width, asset.Height) >= 6000 || ratio <= 0.4 || ratio >= 2.5 {
			return errcode.ErrVirtualHumanInvalid.WithMsg("请调整图片尺寸和比例，宽高均须大于 300 且小于 6000 像素，宽高比大于 0.4 且小于 2.5")
		}
	}
	return nil
}
