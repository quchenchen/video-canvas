package canvasgraph

import (
	"encoding/json"
	"errors"
)

// directorScultaOp 单独列出模型可控制的字段，禁止任意脚本、路径、资产编号与道具类型。
type directorScultaOp struct {
	Op          string          `json:"op"`
	RawPresetID json.RawMessage `json:"presetId,omitempty"`
	Design      json.RawMessage `json:"design,omitempty"`
	presetID    string
	ID          string          `json:"id,omitempty"`
	Label       *string         `json:"label,omitempty"`
	Position    json.RawMessage `json:"position,omitempty"`
	Rotation    json.RawMessage `json:"rotation,omitempty"`
	Size        json.RawMessage `json:"size,omitempty"`
}

func (directorScultaOp) directorOp() {}

// validateSource 区分缺省字段和显式的 null。设计内容在服务端鉴权后由建模编译器校验。
func (op *directorScultaOp) validateSource() error {
	if (op.RawPresetID == nil) == (op.Design == nil) {
		return errors.New("add_sculta 的 presetId 和 design 必须二选一")
	}
	if op.Design != nil {
		if len(op.Design) == 0 || op.Design[0] != '{' {
			return errors.New("add_sculta 的 design 必须是部件设计对象")
		}
		return nil
	}
	if json.Unmarshal(op.RawPresetID, &op.presetID) != nil || op.presetID == "" {
		return errors.New("add_sculta 的 presetId 必须是非空字符串")
	}
	return nil
}

// checkScultaBatch 一批最多构建一个模型，防止先生成素材随后移除引用。
func checkScultaBatch(previous *directorScultaOp, op DirectorOp) error {
	switch next := op.(type) {
	case *directorScultaOp:
		if previous != nil {
			return errors.New("每批最多一个 Sculta 模型")
		}
		return next.validateSource()
	case *directorRemoveOp:
		if previous != nil && next.Op == "remove_prop" && previous.ID != "" && next.ID == previous.ID {
			return errors.New("同一批不能移除刚构建的 Sculta 模型")
		}
	case *directorPropOp:
		if previous != nil && next.Op == "update_prop" && previous.ID != "" && next.ID == previous.ID && next.Kind != nil && *next.Kind != "glb" {
			return errors.New("同一批不能更换刚构建的 Sculta 模型类型")
		}
	}
	return nil
}

// DirectorScultaSource 返回此批请求的预设编号或设计，二者都为空表示不需要建模。
func DirectorScultaSource(ops []DirectorOp) (presetID string, design json.RawMessage) {
	for _, op := range ops {
		if src, ok := op.(*directorScultaOp); ok {
			return src.presetID, src.Design
		}
	}
	return "", nil
}

// BindDirectorSculta 在操作副本中绑定服务端生成的自有模型，将其转换成普通 GLB 道具。
// 一次解析结果可能多次经过预检与画布版本冲突重放，不能改写原操作。
func BindDirectorSculta(ops []DirectorOp, assetID, name string, size [3]float64) ([]DirectorOp, error) {
	if _, ok := directorAssetID(assetID); !ok {
		return nil, directorInvalid("Sculta 未返回有效的模型素材编号")
	}
	out := append([]DirectorOp{}, ops...)
	for i, op := range ops {
		src, ok := op.(*directorScultaOp)
		if !ok {
			continue
		}
		kind := "glb"
		prop := &directorPropOp{Op: "add_prop", Kind: &kind, ID: src.ID, Label: src.Label, Position: src.Position, Rotation: src.Rotation, Size: src.Size, glbAssetID: assetID}
		if prop.Label == nil {
			prop.Label = &name
		}
		if len(prop.Position) == 0 {
			prop.Position = json.RawMessage("[0,0,0]")
		}
		if len(prop.Size) == 0 {
			raw, err := json.Marshal(size)
			if err != nil {
				return nil, directorInvalid("Sculta 模型尺寸无效")
			}
			prop.Size = raw
		}
		out[i] = prop
	}
	return out, nil
}
