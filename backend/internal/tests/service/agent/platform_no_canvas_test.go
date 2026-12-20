package agent_test

import (
	"context"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	. "video-canvas/internal/service/agent"
)

// noCanvasRepo 记录画布归属校验是否被调用：不落画布的调用不应该碰它。
type noCanvasRepo struct{ epochChecks int }

func (*noCanvasRepo) GetCanvas(context.Context, uint64, uint64) (*model.CanvasProject, error) {
	return nil, repository.ErrNotFound
}

func (r *noCanvasRepo) CheckAgentCanvasEpoch(context.Context, uint64, uint64, uint64) error {
	r.epochChecks++
	return repository.ErrNotFound
}

func TestPlatformCanvasOwnershipStillRequired(t *testing.T) {
	repo := &noCanvasRepo{}
	b := NewAgentBridge(BridgeDeps{Repo: repo})
	rc := platformCtx(960502, "all")
	id := rc.CanvasID
	rc.CanvasID = 0
	_, err := b.ExecutePlatformTool(t.Context(), rc, "bad", "model_list", nil)
	wantAgentCode(t, err, errcode.ErrInvalidParams)
	if repo.epochChecks != 0 {
		t.Fatalf("无效声明应在查画布前拒绝，实际 %d 次", repo.epochChecks)
	}
	rc.CanvasID = id
	_, err = b.ExecutePlatformTool(t.Context(), rc, "normal", "model_list", nil)
	wantAgentCode(t, err, errcode.ErrCanvasNotFound)
	if repo.epochChecks != 1 {
		t.Fatalf("画布调用应查一次画布，实际 %d 次", repo.epochChecks)
	}
}
