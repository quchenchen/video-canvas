package service

import (
	"context"
	"errors"
	"slices"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

type filingChannelSource interface {
	FilingTargets(ctx context.Context, key string) ([]provider.FilingTarget, error)
}

func availableFilingTargets(ctx context.Context, source FilingTargetSource, key string) ([]provider.FilingTarget, error) {
	if multi, ok := source.(filingChannelSource); ok {
		return multi.FilingTargets(ctx, key)
	}
	target, err := source.FilingTarget(ctx)
	if err != nil || target == nil || key != "" && target.ChannelKey != key {
		return nil, err
	}
	return []provider.FilingTarget{*target}, nil
}

func (s *VirtualHumanService) selectedFilingTargets(ctx context.Context, keys []string) ([]provider.FilingTarget, error) {
	targets, err := availableFilingTargets(ctx, s.filing, "")
	if err != nil {
		return nil, err
	}
	if len(targets) == 0 {
		return nil, errcode.ErrFilingNotConfigured
	}
	if len(keys) == 0 {
		return targets, nil
	}
	selected := make([]provider.FilingTarget, 0, len(keys))
	for _, target := range targets {
		if slices.Contains(keys, target.ChannelKey) {
			selected = append(selected, target)
		}
	}
	for _, key := range keys {
		if !slices.ContainsFunc(selected, func(target provider.FilingTarget) bool { return target.ChannelKey == key }) {
			return nil, errcode.ErrFilingNotConfigured.WithMsg("所选备案渠道不可用，请刷新后重试")
		}
	}
	return selected, nil
}

func filingTargetFor(ctx context.Context, source FilingTargetSource, key string) (*provider.FilingTarget, error) {
	targets, err := availableFilingTargets(ctx, source, key)
	if err != nil || len(targets) == 0 {
		return nil, err
	}
	return &targets[0], nil
}

func (s *VirtualHumanService) queueImageFilings(img *model.VirtualHumanImage, targets []provider.FilingTarget) {
	if s.workflow == nil {
		return
	}
	s.queueFiling(img, &targets[0])
	if len(targets) == 1 {
		return
	}
	img.Filings = make([]model.VirtualHumanImage, 0, len(targets))
	for _, target := range targets {
		job := model.VirtualHumanImage{UserID: img.UserID, AssetID: img.AssetID, HumanID: img.HumanID}
		s.queueFiling(&job, &target)
		img.Filings = append(img.Filings, job)
	}
}

func imageFilingJobs(image model.VirtualHumanImage) []model.VirtualHumanImage {
	if len(image.Filings) > 0 {
		return image.Filings
	}
	return []model.VirtualHumanImage{image}
}

func matchImageFiling(image *model.VirtualHumanImage, channel string) *model.VirtualHumanImage {
	if channel == "" {
		return image
	}
	for _, job := range imageFilingJobs(*image) {
		if job.ChannelKey == channel {
			return &job
		}
	}
	return nil
}

type imageFilingAdder interface {
	AddImageFiling(ctx context.Context, job *model.VirtualHumanImage) error
}

func (s *VirtualHumanService) enrollExistingInChannel(ctx context.Context, img *model.VirtualHumanImage, channel string) (*model.VirtualHumanView, error) {
	repo, ok := s.repo.(imageFilingAdder)
	if !ok || s.workflow == nil {
		return nil, errcode.ErrFilingNotConfigured
	}
	target, _, err := s.prepareFilingFor(ctx, img.UserID, img.AssetID, channel)
	if err != nil {
		return nil, err
	}
	job := model.VirtualHumanImage{ID: img.ID, UserID: img.UserID, AssetID: img.AssetID}
	s.queueFiling(&job, target)
	if err := repo.AddImageFiling(ctx, &job); err != nil && !errors.Is(err, repository.ErrDuplicate) {
		return nil, err
	}
	return s.humanView(ctx, img.UserID, img.HumanID)
}

func (s *VirtualHumanService) prepareFilingFor(ctx context.Context, userID, assetID uint64, channel string) (*provider.FilingTarget, *provider.AssetFile, error) {
	target, err := filingTargetFor(ctx, s.filing, channel)
	if err != nil {
		return nil, nil, err
	}
	if target == nil {
		return nil, nil, errcode.ErrFilingNotConfigured
	}
	file, err := s.prepareFilingAsset(ctx, userID, assetID)
	return target, file, err
}
