package service

import (
	"context"
	"errors"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// ProjectCreditUsageRepo reads authorized project settlement totals.
type ProjectCreditUsageRepo interface {
	Canvas(ctx context.Context, userID, canvasID uint64, personal bool) (*model.ProjectCreditUsage, error)
	Drama(ctx context.Context, userID, dramaID uint64) (*model.ProjectCreditUsage, error)
}

// ProjectCreditUsageService exposes the project settlement summaries.
type ProjectCreditUsageService struct {
	repo ProjectCreditUsageRepo
}

// NewProjectCreditUsageService constructs the usage read service.
func NewProjectCreditUsageService(repo ProjectCreditUsageRepo) *ProjectCreditUsageService {
	return &ProjectCreditUsageService{repo: repo}
}

// Canvas returns either all canvas settlements or the caller's own settlements.
func (s *ProjectCreditUsageService) Canvas(ctx context.Context, userID, id uint64, personal bool) (*model.ProjectCreditUsage, error) {
	usage, err := s.repo.Canvas(ctx, userID, id, personal)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrCanvasNotFound
	}
	return usage, err
}

// Drama returns the current owner's drama settlement summary.
func (s *ProjectCreditUsageService) Drama(ctx context.Context, userID, id uint64) (*model.ProjectCreditUsage, error) {
	usage, err := s.repo.Drama(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrDramaNotFound
	}
	return usage, err
}
