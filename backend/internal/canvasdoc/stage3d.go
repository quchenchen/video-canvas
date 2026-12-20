package canvasdoc

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
)

// ErrStage3DProtected 表示节点已经带有 Stage3D 舞台，旧客户端或旧写路径试图改写/降级它或恢复副本。
var ErrStage3DProtected = errors.New("已升级的 3D 舞台不允许旧版修改、删除或降级")

// 已识别的 Stage3D 数据版本；更高/无法识别的版本按只读原文保护。
const (
	stage3DVersionV1 = 1
	stage3DVersionV2 = 2
)

// Stage3DNodeState 是一个导演台节点里与迁移保护有关的字段快照。
type Stage3DNodeState struct {
	Kind       string
	HasScene   bool
	Scene      json.RawMessage
	HasStage3D bool
	Stage3D    json.RawMessage
}

// CheckStage3DUpdate 校验整图更新是否试图改写/删除已存在节点的 Stage3D 舞台或恢复副本。
// 节点删除、其他节点修改、旧节点首次升级 v1→v2（源恢复副本不变）都允许；
// 一旦旧节点带有 stage3d，旧 payload 去掉/降级舞台、改写旧 scene 恢复副本都会被拒绝。
func CheckStage3DUpdate(current, next []byte) error {
	currentNodes, err := stage3DNodeStates(current)
	if err != nil {
		return err
	}
	nextNodes, err := stage3DNodeStates(next)
	if err != nil {
		return err
	}
	for id, after := range nextNodes {
		before, exists := currentNodes[id]
		if !exists {
			continue
		}
		if err := CheckStage3DTransition(before, after); err != nil {
			return err
		}
	}
	return nil
}

// IsLegacyStage3D 判断导演台原始数据是否仍是待升级的旧场景或 v1 舞台。
// 已有 v2 时，即使保留着旧 scene 恢复副本，也属于普通编辑。
func IsLegacyStage3D(data map[string]json.RawMessage) bool {
	if raw, exists := data["stage3d"]; exists {
		version, known := stage3DVersion(raw)
		return known && version == stage3DVersionV1
	}
	return data["scene"] != nil
}

// CheckStage3DFieldUpdate 校验协作字段级更新里同一节点的 Stage3D 迁移保护。
func CheckStage3DFieldUpdate(currentData, nextData map[string]json.RawMessage) error {
	return CheckStage3DTransition(stage3DStateFromFields(currentData), stage3DStateFromFields(nextData))
}

// CheckStage3DTransition 比较同一节点更新前后的 Stage3D 相关字段。
func CheckStage3DTransition(current, next Stage3DNodeState) error {
	if !current.HasStage3D {
		return nil
	}
	if next.Kind != "director" || !next.HasStage3D {
		return ErrStage3DProtected
	}
	currentVersion, currentKnown := stage3DVersion(current.Stage3D)
	nextVersion, nextKnown := stage3DVersion(next.Stage3D)
	switch {
	case currentKnown && currentVersion == stage3DVersionV1:
		// v1 只能由能无损处理 v1 的编辑器继续写 v1，或升级到 v2；不能删除/降级。
		if !nextKnown || (nextVersion != stage3DVersionV1 && nextVersion != stage3DVersionV2) {
			return ErrStage3DProtected
		}
	case currentKnown && currentVersion == stage3DVersionV2:
		// v2 之后旧端只读，只允许 v2 编辑，不能回到 v1 或去掉舞台。
		if !nextKnown || nextVersion != stage3DVersionV2 {
			return ErrStage3DProtected
		}
	default:
		// 未知版本或损坏原文：保持原样只读，任何变化都拒绝。
		if !sameStage3DJSON(current.Stage3D, next.Stage3D) {
			return ErrStage3DProtected
		}
	}
	// 迁移前的 data.scene 是恢复副本：存在性、内容都不可被更新改写或删除。
	if current.HasScene != next.HasScene {
		return ErrStage3DProtected
	}
	if current.HasScene && !sameStage3DJSON(current.Scene, next.Scene) {
		return ErrStage3DProtected
	}
	return nil
}

// hasStage3DV2 判断 data.stage3d 是否为当前 v2；用于从分享/普通导出里过滤恢复副本。
func hasStage3DV2(value any) bool {
	version, ok := stage3DVersionFromAny(value)
	return ok && version == stage3DVersionV2
}

// stripStage3DRecovery 在共享/普通导出前移除 v2 节点的旧 scene 恢复副本；当前舞台仍在 stage3d。
func stripStage3DRecovery(data map[string]any) {
	if data == nil {
		return
	}
	if hasStage3DV2(data["stage3d"]) {
		delete(data, "scene")
	}
}

func stage3DNodeStates(raw []byte) (map[string]Stage3DNodeState, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil || top == nil {
		return nil, ErrInvalid
	}
	nodesRaw, ok := top["nodes"]
	if !ok || len(bytes.TrimSpace(nodesRaw)) == 0 || bytes.Equal(bytes.TrimSpace(nodesRaw), []byte("null")) {
		return map[string]Stage3DNodeState{}, nil
	}
	var nodes []json.RawMessage
	if err := json.Unmarshal(nodesRaw, &nodes); err != nil {
		return nil, ErrInvalid
	}
	states := make(map[string]Stage3DNodeState, len(nodes))
	for _, rawNode := range nodes {
		var node map[string]json.RawMessage
		if err := json.Unmarshal(rawNode, &node); err != nil || node == nil {
			return nil, ErrInvalid
		}
		id := rawString(node["id"])
		if id == "" {
			continue
		}
		if _, duplicate := states[id]; duplicate {
			return nil, ErrInvalid
		}
		var data map[string]json.RawMessage
		if dataRaw, exists := node["data"]; exists && len(bytes.TrimSpace(dataRaw)) > 0 {
			if err := json.Unmarshal(dataRaw, &data); err != nil || data == nil {
				return nil, ErrInvalid
			}
		}
		states[id] = stage3DStateFromFields(data)
	}
	return states, nil
}

func stage3DStateFromFields(data map[string]json.RawMessage) Stage3DNodeState {
	if data == nil {
		return Stage3DNodeState{}
	}
	state := Stage3DNodeState{Kind: rawString(data["kind"])}
	if scene, ok := data["scene"]; ok && len(bytes.TrimSpace(scene)) > 0 {
		state.HasScene = true
		state.Scene = scene
	}
	if stage3D, ok := data["stage3d"]; ok && len(bytes.TrimSpace(stage3D)) > 0 {
		state.HasStage3D = true
		state.Stage3D = stage3D
	}
	return state
}

func stage3DVersion(raw json.RawMessage) (int, bool) {
	var value any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&value) != nil {
		return 0, false
	}
	return stage3DVersionFromAny(value)
}

func stage3DVersionFromAny(value any) (int, bool) {
	switch object := value.(type) {
	case map[string]any:
		return stage3DVersionValue(object["version"])
	case map[string]json.RawMessage:
		raw, ok := object["version"]
		if !ok {
			return 0, false
		}
		return stage3DVersion(raw)
	default:
		return 0, false
	}
}

func stage3DVersionValue(rawVersion any) (int, bool) {
	switch version := rawVersion.(type) {
	case json.Number:
		n, err := version.Int64()
		if err != nil || n <= 0 {
			return 0, false
		}
		return int(n), true
	case float64:
		if version <= 0 || version != float64(int(version)) {
			return 0, false
		}
		return int(version), true
	case int:
		if version <= 0 {
			return 0, false
		}
		return version, true
	default:
		return 0, false
	}
}

func sameStage3DJSON(left, right json.RawMessage) bool {
	var leftValue, rightValue any
	leftDec := json.NewDecoder(bytes.NewReader(left))
	leftDec.UseNumber()
	rightDec := json.NewDecoder(bytes.NewReader(right))
	rightDec.UseNumber()
	if leftDec.Decode(&leftValue) != nil || rightDec.Decode(&rightValue) != nil {
		return bytes.Equal(bytes.TrimSpace(left), bytes.TrimSpace(right))
	}
	return reflect.DeepEqual(leftValue, rightValue)
}

func rawString(raw json.RawMessage) string {
	var text string
	if len(raw) == 0 || json.Unmarshal(raw, &text) != nil {
		return ""
	}
	return text
}
