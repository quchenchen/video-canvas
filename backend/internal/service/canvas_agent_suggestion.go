package service

import (
	"context"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

// ListAgentSuggestions 返回当前成员可以比较的小镜建议。
func (s *CanvasCollaborationService) ListAgentSuggestions(ctx context.Context, user, canvas, epoch uint64) ([]repository.CanvasAgentSuggestionReview, error) {
	// 1. 从同一个已提交版本读取授权、待处理建议和字段比较值。
	items, err := s.repo.ListAgentSuggestions(ctx, user, canvas, epoch)
	return items, collaborationError(err)
}

// DecideAgentSuggestion 应用或放弃建议，应用成功后通知当前画布的其他编辑者。
func (s *CanvasCollaborationService) DecideAgentSuggestion(ctx context.Context, user, canvas uint64, id string, req model.CanvasAgentSuggestionDecision) (*repository.CanvasAgentSuggestionOutcome, error) {
	// 1. 事务内重新校验用户可处理建议以及被比较字段的版本。
	result, err := s.repo.DecideAgentSuggestion(ctx, user, canvas, id, req)
	// 2. 应用成功后唤醒协作者回放已经落库的版本。
	if err == nil && result.Status == "applied" {
		s.notice(ctx, canvas, req.Epoch, result.Revision)
	}
	return result, collaborationError(err)
}
