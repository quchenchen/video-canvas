package canvasgraph

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"

	"video-canvas/internal/canvasdoc"
)

// DirectorApplyResult 是一次导演台编排的结果：新图、差异、节点 id、摘要与提醒。
type DirectorApplyResult struct {
	Graph             *Graph
	Changes           []Change
	NodeID            string
	Created           bool
	Migrated          bool
	NoEffectiveChange bool
	DataVersion       string
	State             map[string]any
	Summary           map[string]any
	Warnings          []string
}

// ApplyDirector 在图上应用一批导演台语义操作：新建节点、或修改已有导演台节点。
// 旧 data.scene 只在首次有效修改时迁移为 v2（不改写源 scene 恢复副本）；v2 直接更新；
// v1 与未知/损坏原文只读拒绝；整批原子生效，任何一项或最终校验失败都不产生修改。
func ApplyDirector(g *Graph, nodeID string, ops []DirectorOp, opt Options) (*DirectorApplyResult, error) {
	if len(ops) == 0 {
		return nil, directorInvalid("导演台操作不能为空")
	}
	if len(ops) > MaxOps {
		return nil, directorInvalid("一次最多 %d 项导演台操作，收到 %d 项", MaxOps, len(ops))
	}
	if create, ok := ops[0].(*directorCreateOp); ok {
		if nodeID != "" {
			return nil, directorInvalid("create 新建导演台时不要传 nodeId")
		}
		return createDirectorNode(g, create, ops[1:], opt)
	}
	if nodeID == "" {
		return nil, directorInvalid("修改已有导演台需要 nodeId")
	}
	return editDirectorNode(g, nodeID, ops, opt)
}

func directorLabel(raw *string, fallback string) (string, error) {
	if raw == nil {
		return fallback, nil
	}
	text, ok := directorText(*raw, directorMaxField)
	if !ok {
		return "", directorInvalid("标题不能包含空字符且不超过 %d 字", directorMaxField)
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return "", directorInvalid("标题不能为空")
	}
	return text, nil
}

func uniqueDirectorLabel(g *Graph, base string) string {
	used := map[string]bool{}
	for _, node := range g.Nodes {
		used[node.Label()] = true
	}
	if !used[base] {
		return base
	}
	for i := 2; ; i++ {
		candidate := fmt.Sprintf("%s %d", base, i)
		if !used[candidate] {
			return candidate
		}
	}
}

func createDirectorNode(g *Graph, create *directorCreateOp, rest []DirectorOp, opt Options) (*DirectorApplyResult, error) {
	if create.Position == nil {
		return nil, directorInvalid("create 需要 position（画布坐标 {x,y}）")
	}
	if !directorFinite(create.Position.X) || !directorFinite(create.Position.Y) ||
		math.Abs(create.Position.X) > 1e9 || math.Abs(create.Position.Y) > 1e9 {
		return nil, directorInvalid("create 的 position.x / position.y 必须是有限数字")
	}
	label, err := directorLabel(create.Label, "导演台")
	if err != nil {
		return nil, err
	}
	actorID, cameraID := opt.newID("a_"), opt.newID("c_")
	scene := defaultLegacyScene(actorID, cameraID)
	state := legacySceneToStage3D(scene)
	editor := &directorEditor{state: state, opt: opt}
	for _, op := range rest {
		if err := editor.apply(op); err != nil {
			return nil, err
		}
	}
	if err := validateDirectorStateForWrite(state); err != nil {
		return nil, err
	}
	after := g.Clone()
	id := opt.newID("n_")
	node := Node{
		"id": id, "type": "canvas", "position": map[string]any{"x": create.Position.X, "y": create.Position.Y},
		"data": map[string]any{"kind": KindDirector, "label": uniqueDirectorLabel(g, label), "scene": scene, "stage3d": state},
	}
	after.Nodes = append(after.Nodes, node)
	after.groupsFirst()
	result := &DirectorApplyResult{
		Graph: after, Changes: Diff(g, after), NodeID: id, Created: true,
		DataVersion: DirectorVersionV2, State: state, Warnings: editor.warnings,
	}
	result.Summary = directorSummaryWithMeta(node, state, DirectorVersionV2, true, false, "")
	return result, nil
}

func editDirectorNode(g *Graph, nodeID string, ops []DirectorOp, opt Options) (*DirectorApplyResult, error) {
	info, _, err := InspectDirector(g, nodeID)
	if err != nil {
		return nil, err
	}
	if !info.Editable || info.State == nil {
		return nil, directorInvalid("%s", info.ReadonlyReason)
	}
	legacy := info.DataVersion == DirectorVersionLegacy
	baseline := info.State
	state, _ := deepCopy(baseline).(map[string]any)
	editor := &directorEditor{state: state, opt: opt}
	for _, op := range ops {
		if err := editor.apply(op); err != nil {
			return nil, err
		}
	}
	if err := validateDirectorStateForWrite(state); err != nil {
		return nil, err
	}
	if legacy && directorEffectiveEqual(baseline, state) {
		result := &DirectorApplyResult{
			Graph: g, NodeID: nodeID, NoEffectiveChange: true, DataVersion: DirectorVersionLegacy,
			State: baseline, Warnings: []string{"只改变了当前机位等视图字段，旧场景未迁移、未写入"},
		}
		node := g.Node(nodeID)
		result.Summary = directorSummaryWithMeta(node, baseline, DirectorVersionLegacy, true, true, "")
		return result, nil
	}
	after := g.Clone()
	node := after.Node(nodeID)
	node.Data()["stage3d"] = state
	result := &DirectorApplyResult{
		Graph: after, Changes: Diff(g, after), NodeID: nodeID, Migrated: legacy,
		DataVersion: DirectorVersionV2, State: state, Warnings: editor.warnings,
	}
	if legacy {
		result.Warnings = append(result.Warnings, "首次有效修改已把旧场景升级为 v2 舞台，旧场景保留为恢复副本")
	}
	result.Summary = directorSummaryWithMeta(node, state, DirectorVersionV2, true, false, "")
	return result, nil
}

func directorSummaryWithMeta(node Node, state map[string]any, version string, editable, migrates bool, reason string) map[string]any {
	summary := DirectorSummaryView(state)
	summary["nodeId"] = node.ID()
	summary["label"] = node.Label()
	summary["dataVersion"] = version
	summary["editable"] = editable
	summary["migratesOnEdit"] = migrates
	if reason != "" {
		summary["readonlyReason"] = reason
	}
	return summary
}

func validateDirectorStateForWrite(state map[string]any) error {
	encoded, err := json.Marshal(state)
	if err != nil {
		return directorInvalid("导演台数据无法序列化：%v", err)
	}
	if len(encoded) > DirectorMaxBytes {
		return directorInvalid("导演台数据过大（%dKB，上限 %dKB），请删减关键帧或对象", (len(encoded)+1023)/1024, DirectorMaxBytes/1024)
	}
	if !canvasdoc.ValidStage3D(state) {
		return directorInvalid("导演台数据未通过结构或引用校验，请检查对象 id、引用与取值范围")
	}
	return nil
}

func directorEffectiveEqual(left, right map[string]any) bool {
	clone := func(state map[string]any) map[string]any {
		cloned, _ := deepCopy(state).(map[string]any)
		if cloned == nil {
			return map[string]any{}
		}
		delete(cloned, "activeCameraId")
		delete(cloned, "thumb")
		return cloned
	}
	return reflect.DeepEqual(clone(left), clone(right))
}

type directorEditor struct {
	state    map[string]any
	opt      Options
	warnings []string
}

func (e *directorEditor) apply(op DirectorOp) error {
	switch typed := op.(type) {
	case *directorCreateOp:
		return directorInvalid("create 只能作为这批操作的第一项")
	case *directorStageOp:
		return e.applyStage(typed)
	case *directorActorOp:
		if strings.HasPrefix(stageOpName(typed), "add_") {
			return e.applyAddActor(typed)
		}
		return e.applyUpdateActor(typed)
	case *directorCameraOp:
		if strings.HasPrefix(stageOpName(typed), "add_") {
			return e.applyAddCamera(typed)
		}
		return e.applyUpdateCamera(typed)
	case *directorPropOp:
		if strings.HasPrefix(stageOpName(typed), "add_") {
			return e.applyAddProp(typed)
		}
		return e.applyUpdateProp(typed)
	case *directorScultaOp:
		return directorInvalid("Sculta 模型需要先由服务端构建")
	case *directorRemoveOp:
		return e.applyRemove(typed)
	default:
		return directorInvalid("不支持的导演台操作")
	}
}

// opMarker 接口无法直接比较具体操作种类；解析类型里用 op 字段保存原始操作名。
func stageOpName(op any) string {
	switch typed := op.(type) {
	case *directorActorOp:
		return typed.Op
	case *directorCameraOp:
		return typed.Op
	case *directorPropOp:
		return typed.Op
	default:
		return ""
	}
}

func (e *directorEditor) warn(format string, args ...any) {
	e.warnings = append(e.warnings, fmt.Sprintf(format, args...))
}

func stageList(state map[string]any, key string) []any {
	list, _ := state[key].([]any)
	if list == nil {
		list = []any{}
	}
	return list
}

func findStageItem(list []any, id string) int {
	for index, item := range list {
		if directorString(directorMap(item)["id"]) == id {
			return index
		}
	}
	return -1
}

func (e *directorEditor) newObjectID(given string, list []any, prefix string) (string, error) {
	if given != "" {
		if _, ok := directorRecordID(given); !ok {
			return "", directorInvalid("对象 id 需为 1–128 字的非空字符串且不含空字符")
		}
		if findStageItem(list, given) >= 0 {
			return "", directorInvalid("对象 id %q 已存在", given)
		}
		return given, nil
	}
	for attempt := 0; attempt < 32; attempt++ {
		id := e.opt.newID(prefix)
		if findStageItem(list, id) < 0 {
			return id, nil
		}
	}
	return "", directorInvalid("无法生成唯一对象 id")
}

func (e *directorEditor) requireItem(list []any, id, kind string) (int, map[string]any, error) {
	if id == "" {
		return -1, nil, directorInvalid("update/remove 需要对象 id")
	}
	index := findStageItem(list, id)
	if index < 0 {
		return -1, nil, directorInvalid("%s %q 不存在", kind, id)
	}
	return index, directorMap(list[index]), nil
}

func directorVec3Raw(raw json.RawMessage, positive bool, what string) ([]any, error) {
	if len(raw) == 0 {
		return nil, directorInvalid("%s不能为空，需要 [x,y,z]", what)
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, directorInvalid("%s 需要 [x,y,z] 三个数字", what)
	}
	vec, ok := directorVec3(value, positive)
	if !ok {
		if positive {
			return nil, directorInvalid("%s 需要三个大于 0 的有限数字", what)
		}
		return nil, directorInvalid("%s 需要三个有限数字", what)
	}
	return vec, nil
}

func directorOptionalVec3(raw json.RawMessage, positive bool, what string) ([]any, bool, error) {
	if len(raw) == 0 {
		return nil, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, false, nil
	}
	vec, err := directorVec3Raw(raw, positive, what)
	return vec, true, err
}

func directorNullableText(raw json.RawMessage, limit int, what string) (text string, present, clearField bool, err error) {
	if len(raw) == 0 {
		return "", false, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", true, true, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", false, false, directorInvalid("%s需为不超过 %d 字的文本或 null", what, limit)
	}
	if _, ok := directorText(value, limit); !ok {
		return "", false, false, directorInvalid("%s需为不超过 %d 字的文本或 null", what, limit)
	}
	return value, true, false, nil
}

func directorNullableNumber(raw json.RawMessage, lower, upper float64, what string) (number float64, present, clearField bool, err error) {
	if len(raw) == 0 {
		return 0, false, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, true, true, nil
	}
	value, ok := directorNumberInRaw(raw, lower, upper)
	if !ok {
		return 0, false, false, directorInvalid("%s需为 %g–%g 之间的数字或 null", what, lower, upper)
	}
	return value, true, false, nil
}

func directorNumberInRaw(raw json.RawMessage, lower, upper float64) (float64, bool) {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return 0, false
	}
	return directorNumberIn(value, lower, upper)
}

func directorNullableEnum(raw json.RawMessage, allowed map[string]bool, what string) (text string, present, clearField bool, err error) {
	if len(raw) == 0 {
		return "", false, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", true, true, nil
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || !allowed[value] {
		return "", false, false, directorInvalid("%s 取值不合法", what)
	}
	return value, true, false, nil
}
