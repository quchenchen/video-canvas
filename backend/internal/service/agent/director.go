package agent

import (
	"context"
	"fmt"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
)

// DirectorState 读取导演台节点摘要或分区详情，并记录该节点已读，供 canvas_director_get_state 使用。
// 只读 v1/未知原文返回受限摘要；旧 data.scene 返回内存迁移视图，不写回画布。
func (s *AgentCanvasService) DirectorState(ctx context.Context, run *model.AgentRun, nodeID, section string) (map[string]any, error) {
	g, revision, err := s.load(ctx, run)
	if err != nil {
		return nil, err
	}
	info, _, err := canvasgraph.InspectDirector(g, nodeID)
	if err != nil {
		return nil, err
	}
	view, err := canvasgraph.DirectorView(info, section)
	if err != nil {
		return nil, err
	}
	if err := s.repo.RecordCanvasReads(ctx, canvasReadRows(run, []string{nodeID}, revision)); err != nil {
		return nil, fmt.Errorf("记录导演台已读状态失败：%w", err)
	}
	if section == "" || section == "summary" {
		s.annotateSculta(ctx, view)
	}
	return view, nil
}

// ApplyDirectorOps 在画布上应用一批导演台语义操作：修改已有导演台前必须读过该节点；
// 新建不需要先读。整批写入走 mutate 的乐观锁、改动日志、协作字段校验与前端推送。
func (s *AgentCanvasService) ApplyDirectorOps(ctx context.Context, run *model.AgentRun, toolCallID, nodeID string, ops []canvasgraph.DirectorOp) (*WriteResult, error) {
	// 1. 同一次工具重放只构建一份，避免并发请求在改动日志写入前各自生成 GLB。
	key := IdempotencyKeyFrom(ctx)
	if presetID, design := canvasgraph.DirectorScultaSource(ops); key == "" || (presetID == "" && design == nil) {
		return s.applyDirectorBatch(ctx, run, toolCallID, nodeID, ops)
	}
	group := fmt.Sprintf("%d/%d/%d/%d/%d/%q/%q", run.UserID, run.CanvasID, run.SessionID, run.ID, run.CollaborationEpoch, nodeID, key)
	result, err, _ := s.scultaWrites.Do(group, func() (any, error) {
		return s.applyDirectorBatch(ctx, run, toolCallID, nodeID, ops)
	})
	if err != nil {
		return nil, err
	}
	return result.(*WriteResult), nil
}

// applyDirectorBatch 在版本冲突重试时复用同一次请求的自有素材，重新校验最新舞台。
func (s *AgentCanvasService) applyDirectorBatch(ctx context.Context, run *model.AgentRun, toolCallID, nodeID string, ops []canvasgraph.DirectorOp) (*WriteResult, error) {
	var prepared []canvasgraph.DirectorOp
	res, extra, err := s.mutate(ctx, run, toolCallID, model.MutationDirector, 0, func(g *canvasgraph.Graph) (*edit, error) {
		if err := s.requireDirectorRead(ctx, run, nodeID); err != nil {
			return nil, err
		}
		if prepared == nil {
			ready, err := s.prepareDirectorSculta(ctx, run.UserID, g, nodeID, ops)
			if err != nil {
				return nil, err
			}
			prepared = ready
		}
		r, err := canvasgraph.ApplyDirector(g, nodeID, prepared, canvasgraph.Options{})
		if err != nil {
			return nil, err
		}
		return &edit{graph: r.Graph, changes: r.Changes, extra: r.Warnings}, nil
	})
	if res != nil {
		if w, ok := extra.([]string); ok {
			res.Warnings = w
		}
	}
	return res, err
}
