package agent

import (
	"context"
	"encoding/json"
	"fmt"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
)

// directorModeAllowed 限制导演台编排只在能改画布的创作模式可用（全能创作、分镜搭建、短剧助手）。
func directorModeAllowed(mode string) bool {
	switch mode {
	case "", model.AgentModeAll, model.AgentModeStoryboard, model.AgentModeDrama:
		return true
	default:
		return false
	}
}

// toolDirectorGetState 读取导演台舞台摘要或分区详情，并记录节点已读供后续编排。
func (b *AgentBridge) toolDirectorGetState(ctx context.Context, tc *toolCall) (*toolOut, error) {
	if !directorModeAllowed(tc.sess.mode) {
		return nil, fail("当前模式不能读取 3D 导演台编排状态。")
	}
	var a struct {
		NodeID  string `json:"nodeId"`
		Section string `json:"section"`
	}
	if err := json.Unmarshal(tc.args, &a); err != nil {
		return nil, fail("参数格式不对：%v", err)
	}
	if a.NodeID == "" {
		return nil, fail("参数里需要 nodeId（导演台节点 id）")
	}
	view, err := b.d.Canvas.DirectorState(ctx, tc.run, a.NodeID, a.Section)
	if err != nil {
		return nil, err
	}
	content, err := jsonOut(view)
	return &toolOut{content: content, summary: "读取导演台状态", extra: map[string]any{"node_ids": []string{a.NodeID}}}, err
}

// toolDirectorApplyOps 应用一批导演台语义操作；修改已有节点前要求先读过状态。
func (b *AgentBridge) toolDirectorApplyOps(ctx context.Context, tc *toolCall) (*toolOut, error) {
	if !directorModeAllowed(tc.sess.mode) {
		return nil, fail("当前模式不能编排 3D 导演台。")
	}
	var a struct {
		NodeID string          `json:"nodeId"`
		Ops    json.RawMessage `json:"ops"`
	}
	if err := json.Unmarshal(tc.args, &a); err != nil {
		return nil, fail("参数格式不对：%v", err)
	}
	if len(a.Ops) == 0 {
		return nil, fail("参数里需要 ops 数组")
	}
	ops, err := canvasgraph.ParseDirectorOps(a.Ops)
	if err != nil {
		return nil, err
	}
	res, err := b.d.Canvas.ApplyDirectorOps(ctx, tc.run, tc.id, a.NodeID, ops)
	if err != nil {
		return nil, err
	}
	nodeID := a.NodeID
	if nodeID == "" && len(res.Created) > 0 {
		nodeID = res.Created[0]
	}
	out := map[string]any{"ok": true, "node_id": nodeID, "changes": res.Changes, "revision": res.Revision}
	if len(res.Warnings) > 0 {
		out["warnings"] = res.Warnings
	}
	if nodeID != "" {
		if view, stateErr := b.d.Canvas.DirectorState(ctx, tc.run, nodeID, "summary"); stateErr == nil {
			out["summary"] = view
		}
	}
	content, err := jsonOut(out)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	if nodeID != "" {
		ids = append(ids, nodeID)
	}
	summary := fmt.Sprintf("应用 %d 项导演台操作", len(ops))
	if len(res.Created) > 0 {
		summary = fmt.Sprintf("新建导演台并应用 %d 项操作", len(ops))
	}
	extra := map[string]any{"node_ids": ids, "created": res.Created, "updated": res.Updated}
	return &toolOut{content: content, summary: summary, extra: extra}, nil
}
