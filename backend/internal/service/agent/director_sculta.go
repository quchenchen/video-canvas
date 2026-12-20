package agent

import (
	"context"
	"encoding/json"
	"errors"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/sculta"
)

// ScultaCustomBuilder 是运行器可选的自定义建模能力。只接收服务端校验、编译过的设计。
type ScultaCustomBuilder interface {
	// SupportsCustom 表示引擎是否提供组合造型能力，运行状态另行检查。
	SupportsCustom() bool
	// BuildCustomForAgent 将模型登记到当前用户，返回自有素材编号及真实尺寸。
	BuildCustomForAgent(context.Context, uint64, *sculta.Design) (string, [3]float64, error)
}

// SetScultaCustomBuilder 可选注入，旧运行器仍可仅提供预设。
func (s *AgentCanvasService) SetScultaCustomBuilder(builder ScultaCustomBuilder) {
	s.scultaCustom = builder
}

func (s *AgentCanvasService) supportsScultaCustom() bool {
	return s.scultaCustom != nil && s.scultaCustom.SupportsCustom()
}

// SetScultaBuilder 注入服务器端建模与入库能力。回调只接收已验证的用户编号和预设编号。
func (s *AgentCanvasService) SetScultaBuilder(fn func(context.Context, uint64, string) (string, [3]float64, error)) {
	s.scultaBuilder = fn
}

// SetScultaAvailable 注入工具状态探测，不传时按未启用处理。
func (s *AgentCanvasService) SetScultaAvailable(fn func(context.Context) bool) {
	s.scultaAvailable = fn
}

// canBuildSculta 实际执行前再次探测，避免使用已失效的历史摘要。
func (s *AgentCanvasService) canBuildSculta(ctx context.Context) bool {
	return s.scultaBuilder != nil && s.scultaAvailable != nil && s.scultaAvailable(ctx)
}

// annotateSculta 只为可编辑的摘要提供可选预设，详情和不可编辑舞台不触发探测。
func (s *AgentCanvasService) annotateSculta(ctx context.Context, view map[string]any) {
	available := view["editable"] == true && s.canBuildSculta(ctx)
	view["scultaAvailable"] = available
	view["scultaCustomAvailable"] = available && s.supportsScultaCustom()
	if available {
		view["scultaPresets"] = sculta.Presets()
	}
}

// resolveScultaSource 根据已解析的互斥输入，确定预检用的实际尺寸和默认标题。
func resolveScultaSource(presetID string, raw json.RawMessage) (sculta.Preset, *sculta.Design, error) {
	if raw != nil {
		design, err := sculta.CompileDesign(raw)
		if err != nil {
			return sculta.Preset{}, nil, fail("add_sculta 的 design 不合法，舞台未修改。%s", err)
		}
		return sculta.Preset{Name: "自定义白模", Size: design.Size}, design, nil
	}
	preset, ok := sculta.Lookup(presetID)
	if !ok {
		return sculta.Preset{}, nil, fail("未知的 Sculta presetId，请从导演台摘要 scultaPresets 中选择预设。")
	}
	return preset, nil, nil
}

// prepareDirectorSculta 在已有权限与幂等检查之后、数据库事务之外构建，返回可复用的已绑定操作。
func (s *AgentCanvasService) prepareDirectorSculta(ctx context.Context, userID uint64, g *canvasgraph.Graph, nodeID string, ops []canvasgraph.DirectorOp) ([]canvasgraph.DirectorOp, error) {
	// 1. 普通编排无需启动外部程序。预设来自服务端目录，设计仅允许受限的几何部件。
	presetID, raw := canvasgraph.DirectorScultaSource(ops)
	if presetID == "" && raw == nil {
		return ops, nil
	}
	spec, design, err := resolveScultaSource(presetID, raw)
	if err != nil {
		return nil, err
	}
	// 2. 在图副本上用最长合法编号校验整批操作，确保舞台可写、大小及引用合法。预检结果不提交。
	draft, err := canvasgraph.BindDirectorSculta(ops, "18446744073709551615", spec.Name, spec.Size)
	if err != nil {
		return nil, err
	}
	if _, err = canvasgraph.ApplyDirector(g, nodeID, draft, canvasgraph.Options{}); err != nil {
		return nil, err
	}
	if !s.canBuildSculta(ctx) {
		return nil, fail("Sculta 暂不可用，未修改舞台。可改用内置道具，或请用户在资产面板导入 GLB。")
	}
	// 3. 仅允许注入本次用户构建得到的模型。不能把底层命令、路径和日志发给模型。
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var id string
	var size [3]float64
	if design != nil {
		if !s.supportsScultaCustom() {
			return nil, fail("当前 Sculta 不支持自定义造型，舞台未修改。请告知用户，可改用已有预设、内置道具或导入 GLB。")
		}
		id, size, err = s.scultaCustom.BuildCustomForAgent(ctx, userID, design)
	} else {
		id, size, err = s.scultaBuilder(ctx, userID, spec.ID)
	}
	if err != nil {
		var business *errcode.Error
		if errors.As(err, &business) {
			return nil, fail("Sculta 构建未完成，舞台未修改。%s。可改用内置道具或导入 GLB。", business.Msg)
		}
		return nil, fail("Sculta 构建未完成，舞台未修改。请稍后重试，或改用内置道具或导入 GLB。")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return canvasgraph.BindDirectorSculta(ops, id, spec.Name, size)
}
