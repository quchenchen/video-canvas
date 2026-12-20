package canvasgraph

import (
	"bytes"
	"encoding/json"
	"fmt"
)

// DirectorOp 是一项小镜对导演台舞台的语义操作；由 ParseDirectorOps 解析成具体类型。
type DirectorOp interface{ directorOp() }

type directorPoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type directorCreateOp struct {
	Op       string         `json:"op"`
	Label    *string        `json:"label,omitempty"`
	Position *directorPoint `json:"position,omitempty"`
}

func (directorCreateOp) directorOp() {}

type directorStageOp struct {
	Op               string          `json:"op"`
	Duration         *float64        `json:"duration,omitempty"`
	LightingPreset   json.RawMessage `json:"lightingPreset,omitempty"`
	ShowGrid         json.RawMessage `json:"showGrid,omitempty"`
	ScenePrompt      json.RawMessage `json:"scenePrompt,omitempty"`
	ActiveCameraID   json.RawMessage `json:"activeCameraId,omitempty"`
	StartCameraID    json.RawMessage `json:"startCameraId,omitempty"`
	EndCameraID      json.RawMessage `json:"endCameraId,omitempty"`
	CameraMoveEasing json.RawMessage `json:"cameraMoveEasing,omitempty"`
	KeyLightAngle    json.RawMessage `json:"keyLightAngle,omitempty"`
	AmbientIntensity json.RawMessage `json:"ambientIntensity,omitempty"`
}

func (directorStageOp) directorOp() {}

type directorActorOp struct {
	Op          string          `json:"op"`
	ID          string          `json:"id,omitempty"`
	Label       *string         `json:"label,omitempty"`
	FigureModel *string         `json:"figureModel,omitempty"`
	Position    json.RawMessage `json:"position,omitempty"`
	RotationY   *float64        `json:"rotationY,omitempty"`
	Height      *float64        `json:"height,omitempty"`
	Color       *string         `json:"color,omitempty"`
	PosePreset  *string         `json:"posePreset,omitempty"`
	PoseJoints  json.RawMessage `json:"poseJoints,omitempty"`
	Keys        json.RawMessage `json:"keys,omitempty"`
	Visible     *bool           `json:"visible,omitempty"`
	Locked      *bool           `json:"locked,omitempty"`
}

func (directorActorOp) directorOp() {}

type directorCameraOp struct {
	Op            string          `json:"op"`
	ID            string          `json:"id,omitempty"`
	Label         *string         `json:"label,omitempty"`
	Position      json.RawMessage `json:"position,omitempty"`
	Target        json.RawMessage `json:"target,omitempty"`
	Fov           *float64        `json:"fov,omitempty"`
	AspectRatio   json.RawMessage `json:"aspectRatio,omitempty"`
	LookAt        json.RawMessage `json:"lookAt,omitempty"`
	FocalLengthMm json.RawMessage `json:"focalLengthMm,omitempty"`
	ShotPreset    json.RawMessage `json:"shotPreset,omitempty"`
	Keys          json.RawMessage `json:"keys,omitempty"`
}

func (directorCameraOp) directorOp() {}

type directorPropOp struct {
	// glbAssetID 只能由服务端绑定，模型输入的同名字段会被严格解码拒绝。
	glbAssetID string
	Op         string          `json:"op"`
	ID         string          `json:"id,omitempty"`
	Label      *string         `json:"label,omitempty"`
	Kind       *string         `json:"kind,omitempty"`
	Position   json.RawMessage `json:"position,omitempty"`
	Rotation   json.RawMessage `json:"rotation,omitempty"`
	Size       json.RawMessage `json:"size,omitempty"`
	Color      *string         `json:"color,omitempty"`
	Visible    *bool           `json:"visible,omitempty"`
	Locked     *bool           `json:"locked,omitempty"`
}

func (directorPropOp) directorOp() {}

type directorRemoveOp struct {
	Op string `json:"op"`
	ID string `json:"id"`
}

func (directorRemoveOp) directorOp() {}

// ParseDirectorOps 解析一批导演台语义操作（1–30 项），每项按 op 严格校验字段名，不认识的字段直接拒绝。
func ParseDirectorOps(raw []byte) ([]DirectorOp, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, directorInvalid("缺少 ops 数组")
	}
	var items []json.RawMessage
	if err := json.Unmarshal(trimmed, &items); err != nil {
		return nil, directorInvalid("ops 必须是操作数组：%v", err)
	}
	if len(items) == 0 {
		return nil, directorInvalid("导演台 ops 不能为空")
	}
	if len(items) > MaxOps {
		return nil, directorInvalid("一次最多 %d 项导演台操作，收到 %d 项", MaxOps, len(items))
	}
	ops := make([]DirectorOp, 0, len(items))
	var sculta *directorScultaOp
	for index, item := range items {
		op, err := parseDirectorOp(item)
		if err != nil {
			return nil, directorInvalid("第 %d 项：%v", index+1, err)
		}
		if err := checkScultaBatch(sculta, op); err != nil {
			return nil, directorInvalid("第 %d 项：%v", index+1, err)
		}
		if model, ok := op.(*directorScultaOp); ok {
			sculta = model
		}
		ops = append(ops, op)
	}
	return ops, nil
}

func parseDirectorOp(raw json.RawMessage) (DirectorOp, error) {
	var head struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal(raw, &head); err != nil || head.Op == "" {
		return nil, fmt.Errorf("每项都要有 op")
	}
	switch head.Op {
	case "create":
		return decodeDirectorOp[directorCreateOp](raw, "create")
	case "set_stage":
		return decodeDirectorOp[directorStageOp](raw, "set_stage")
	case "add_actor", "update_actor":
		return decodeDirectorOp[directorActorOp](raw, head.Op)
	case "add_camera", "update_camera":
		return decodeDirectorOp[directorCameraOp](raw, head.Op)
	case "add_sculta":
		return decodeDirectorOp[directorScultaOp](raw, head.Op)
	case "add_prop", "update_prop":
		return decodeDirectorOp[directorPropOp](raw, head.Op)
	case "remove_actor", "remove_camera", "remove_prop":
		return decodeDirectorOp[directorRemoveOp](raw, head.Op)
	default:
		return nil, fmt.Errorf("不认识的 op %q（可选 create / set_stage / add_actor / update_actor / remove_actor / add_camera / update_camera / remove_camera / add_sculta / add_prop / update_prop / remove_prop）", head.Op)
	}
}

func decodeDirectorOp[T any](raw json.RawMessage, name string) (DirectorOp, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var op T
	if err := decoder.Decode(&op); err != nil {
		return nil, fmt.Errorf("%s 的字段不对：%w", name, err)
	}
	return any(&op).(DirectorOp), nil
}
