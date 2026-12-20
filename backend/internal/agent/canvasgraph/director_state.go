package canvasgraph

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"

	"video-canvas/internal/canvasdoc"
)

// 3D 导演台（Stage3D）的数据约束，与 web/src/types/stage3d.ts、migrate.ts 对齐。
const (
	DirectorMaxActors    = 8
	DirectorMaxCameras   = 6
	DirectorMaxProps     = 30
	DirectorMaxSnapshots = 24
	DirectorMaxKeys      = 2000
	// DirectorMaxBytes 是 Agent 写入单份舞台 JSON 的体积上限（与前端 MAX_SCENE_BYTES 一致）。
	DirectorMaxBytes    = 256 * 1024
	directorDeg         = math.Pi / 180
	directorDefaultDur  = 5.0
	directorMinDur      = 1.0
	directorMaxDur      = 15.0
	directorMaxText     = 64000
	directorMaxField    = 128
	directorMinAspect   = 0.05
	directorMaxAspect   = 20.0
	directorTargetDist  = 4.0
	directorTargetY     = 1.3
	directorDefaultMale = 1.78
	directorDefaultFem  = 1.68
	directorPropColor   = "#94a3b8"
	directorActorColor  = "#d4d4d8"
	// 版本标识。
	DirectorVersionLegacy      = "legacy"
	DirectorVersionV1          = "v1"
	DirectorVersionV2          = "v2"
	DirectorVersionUnsupported = "unsupported"
)

var directorPosePresets = map[string]bool{
	"idle": true, "walk": true, "run": true, "sit": true, "dialogue": true, "action": true,
	"crouch": true, "point": true, "stand": true, "talk": true, "armsCrossed": true,
	"wave": true, "raiseHand": true, "lookBack": true, "lying": true,
}

// legacyPosePresets 是旧姿势 id → Stage3D 姿势预设（保留倒地等精确姿势）。
var legacyPosePresets = map[string]string{
	"stand": "idle", "walk": "walk", "run": "run", "sit": "sit", "crouch": "crouch",
	"point": "point", "armsCrossed": "armsCrossed", "wave": "wave", "talk": "dialogue",
	"raiseHand": "raiseHand", "lookBack": "lookBack", "lying": "lying",
}

var directorPropKinds = map[string]bool{
	"box": true, "cylinder": true, "sphere": true, "plane": true,
	"table": true, "chair": true, "sofa": true, "bed": true, "cabinet": true, "door": true,
	"wall": true, "stairs": true, "car": true, "tree": true,
	"floor": true, "desk": true, "pillar": true, "arch": true, "glb": true,
}

var directorLightingPresets = map[string]bool{"studio": true, "cyber": true, "golden": true}

var directorMoveEasings = map[string]bool{"easeInOut": true, "linear": true}

var directorPoseJointNames = map[string]bool{
	"headYaw": true, "headPitch": true, "torsoLean": true, "leftArmRaise": true,
	"rightArmRaise": true, "leftElbow": true, "rightElbow": true, "leftLegSwing": true,
	"rightLegSwing": true,
}

// DirectorNodeInfo 是导演台节点读档后的状态视图。
type DirectorNodeInfo struct {
	NodeID         string
	Label          string
	DataVersion    string
	Editable       bool
	MigratesOnEdit bool
	ReadonlyReason string
	State          map[string]any // legacy 内存迁移视图或 v2 原始状态；v1/未知为 nil
	Raw            map[string]any // v1 原文（仅用于摘要），其他为空
}

func directorInvalid(format string, args ...any) error {
	return fmt.Errorf("%w："+format, append([]any{ErrInvalid}, args...)...)
}

func directorMap(value any) map[string]any {
	m, _ := value.(map[string]any)
	return m
}

func directorString(value any) string {
	s, _ := value.(string)
	return s
}

func directorNumber(value any) (float64, bool) {
	switch n := value.(type) {
	case float64:
		return n, directorFinite(n)
	case json.Number:
		f, err := n.Float64()
		return f, err == nil && directorFinite(f)
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	default:
		return 0, false
	}
}

func directorFinite(n float64) bool {
	return !math.IsNaN(n) && !math.IsInf(n, 0)
}

func directorNumberIn(value any, lower, upper float64) (float64, bool) {
	n, ok := directorNumber(value)
	return n, ok && n >= lower && n <= upper
}

// clampDirectorNumber 把有限数字收进 schema 允许的范围，旧档迁移不得因极端值整份退回默认场景。
func clampDirectorNumber(value, lower, upper float64) float64 {
	if !directorFinite(value) {
		return lower
	}
	return math.Min(upper, math.Max(lower, value))
}

func clampLegacyCoordinate(value any) float64 {
	n, _ := directorNumber(value)
	return clampDirectorNumber(n, -999990, 999990)
}

func clampLegacyNumber(value any) float64 {
	n, _ := directorNumber(value)
	return clampDirectorNumber(n, -1e6, 1e6)
}

func clampLegacyRadians(yawDegrees any) float64 {
	n, _ := directorNumber(yawDegrees)
	return clampDirectorNumber(n*directorDeg, -1e6, 1e6)
}

func directorRecordID(value any) (string, bool) {
	s, ok := value.(string)
	if !ok || s == "" || utf8.RuneCountInString(s) > 128 || strings.ContainsRune(s, 0) {
		return "", false
	}
	return s, true
}

// directorAssetID 读取数字素材 id（与 canvasdoc 的 Stage3D 引用校验一致）。
func directorAssetID(value any) (string, bool) {
	text, ok := value.(string)
	if !ok || text == "" || len(text) > 20 {
		return "", false
	}
	id, err := strconv.ParseUint(text, 10, 64)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != text {
		return "", false
	}
	return text, true
}

// directorThumbURLSafe 与 canvasdoc.ValidStage3D 保持一致：只允许本地相对地址，不允许外部协议。
func directorThumbURLSafe(text string) bool {
	if text == "" || utf8.RuneCountInString(text) > directorMaxText || strings.ContainsRune(text, 0) {
		return false
	}
	return !strings.Contains(text, "://") && !strings.HasPrefix(text, "//") &&
		!strings.HasPrefix(text, "data:") && !strings.HasPrefix(text, "blob:")
}

func directorText(value any, limit int) (string, bool) {
	s, ok := value.(string)
	return s, ok && !strings.ContainsRune(s, 0) && utf8.RuneCountInString(s) <= limit
}

// directorVec3 读出 [x,y,z]；positive 为真时三个分量都必须大于 0（尺寸/缩放）。
func directorVec3(value any, positive bool) ([]any, bool) {
	items, ok := value.([]any)
	if !ok || len(items) != 3 {
		return nil, false
	}
	out := make([]any, 3)
	for i, item := range items {
		n, ok := directorNumber(item)
		if !ok || n < -1e6 || n > 1e6 || (positive && n <= 0) {
			return nil, false
		}
		out[i] = n
	}
	return out, true
}

func clampDirectorDuration(value float64) float64 {
	rounded := math.Round(value*2) / 2
	return math.Min(directorMaxDur, math.Max(directorMinDur, rounded))
}

func clampLegacyScale(value any) float64 {
	n, ok := directorNumber(value)
	if !ok {
		return 1
	}
	return math.Min(1.2, math.Max(0.8, n))
}

func directorFigureHeight(model string) float64 {
	if model == "female" {
		return directorDefaultFem
	}
	return directorDefaultMale
}

// directorAspectValue 规整机位画幅：预设名、自定义 w:h 或 0.05–20 的数值；坏值回退 16:9。
func directorAspectValue(value any) any {
	switch typed := value.(type) {
	case string:
		switch typed {
		case "16:9", "9:16", "1:1", "4:3", "21:9":
			return typed
		}
		if len(typed) > 32 {
			return "16:9"
		}
		widthText, heightText, ok := strings.Cut(typed, ":")
		if !ok {
			return "16:9"
		}
		width, widthErr := parseFiniteFloat(widthText)
		height, heightErr := parseFiniteFloat(heightText)
		if widthErr != nil || heightErr != nil || width <= 0 || height <= 0 {
			return "16:9"
		}
		ratio := width / height
		if ratio < directorMinAspect || ratio > directorMaxAspect {
			return "16:9"
		}
		return ratio
	case json.Number, float64, int, int64:
		ratio, ok := directorNumber(typed)
		if ok && ratio >= directorMinAspect && ratio <= directorMaxAspect {
			return ratio
		}
	}
	return "16:9"
}

func parseFiniteFloat(text string) (float64, error) {
	n, err := strconv.ParseFloat(text, 64)
	if err != nil || !directorFinite(n) {
		return 0, fmt.Errorf("bad number %q", text)
	}
	return n, nil
}

// cameraTargetFromAngles 按旧导演台约定（yaw=0 朝 -z，pitch 抬头为正）算默认目标点。
func cameraTargetFromAngles(position [3]float64, yawDeg, pitchDeg float64) []any {
	yaw, pitch := yawDeg*directorDeg, pitchDeg*directorDeg
	cosPitch := math.Cos(pitch)
	return []any{
		clampDirectorNumber(position[0]+math.Sin(yaw)*cosPitch*directorTargetDist, -1e6, 1e6),
		clampDirectorNumber(position[1]+math.Sin(pitch)*directorTargetDist, -1e6, 1e6),
		clampDirectorNumber(position[2]-math.Cos(yaw)*cosPitch*directorTargetDist, -1e6, 1e6),
	}
}

func defaultLegacyScene(actorID, cameraID string) map[string]any {
	camera := map[string]any{
		"id": cameraID, "name": "机位1", "aspect": "16:9",
		"x": 0.0, "y": 1.6, "z": 4.0, "yaw": 0.0, "pitch": math.Atan2(-0.3, 4) / directorDeg,
		"fov": 50.0, "lookAt": actorID, "keys": []any{},
	}
	return map[string]any{
		"version": float64(1), "duration": directorDefaultDur, "activeCameraId": cameraID,
		"characters": []any{map[string]any{
			"id": actorID, "name": "角色A", "color": directorActorColor, "model": "male",
			"pose": "stand", "scale": 1.0, "x": 0.0, "z": 0.0, "yaw": 180.0, "keys": []any{},
		}},
		"props":   []any{},
		"cameras": []any{camera},
	}
}

func defaultStage3DState(actorID, cameraID string) map[string]any {
	return legacySceneToStage3D(defaultLegacyScene(actorID, cameraID))
}

// legacyStateFromData 把节点 data.scene 规整并迁移成内存 v2 视图；坏场景回退默认场景。
func legacyStateFromData(raw any) map[string]any {
	scene, ok := normalizeLegacyScene(raw)
	if !ok {
		return defaultStage3DState("a_default", "c_default")
	}
	state := legacySceneToStage3D(scene)
	if !validDirectorState(state) {
		return defaultStage3DState("a_default", "c_default")
	}
	return state
}

func validDirectorState(state map[string]any) bool {
	if state == nil {
		return false
	}
	encoded, err := json.Marshal(state)
	if err != nil || len(encoded) > DirectorMaxBytes {
		return false
	}
	return canvasdoc.ValidStage3D(state)
}

// InspectDirector 读取导演台节点状态：旧 scene 给出内存迁移视图，v2 校验后使用，
// v1/未知或损坏原文保留只读（不自动改写或降级）。
func InspectDirector(g *Graph, nodeID string) (*DirectorNodeInfo, Node, error) {
	node := g.Node(nodeID)
	if node == nil || node.IsGroup() || node.Kind() != KindDirector {
		return nil, nil, directorInvalid("节点 %q 不存在或不是导演台节点", nodeID)
	}
	data := node.Data()
	info := &DirectorNodeInfo{NodeID: nodeID, Label: node.Label()}
	rawStage, hasStage := data["stage3d"]
	if !hasStage {
		info.DataVersion = DirectorVersionLegacy
		info.Editable = true
		info.MigratesOnEdit = true
		info.State = legacyStateFromData(data["scene"])
		return info, node, nil
	}
	stage := directorMap(rawStage)
	if stage == nil {
		info.DataVersion = DirectorVersionUnsupported
		info.ReadonlyReason = "舞台数据已损坏，已原样保留只读；请在 3D 导演台里查看"
		return info, node, nil
	}
	version, _ := directorNumber(stage["version"])
	switch version {
	case 2:
		if !validDirectorState(stage) {
			info.DataVersion = DirectorVersionUnsupported
			info.ReadonlyReason = "舞台数据结构不符合当前规范，已原样保留只读；请在 3D 导演台里查看"
			return info, node, nil
		}
		info.DataVersion = DirectorVersionV2
		info.Editable = true
		info.State = stage
		return info, node, nil
	case 1:
		info.DataVersion = DirectorVersionV1
		info.ReadonlyReason = "v1 舞台数据需先在 3D 导演台工作台无损升级到 v2，暂不可由小镜编排"
		info.Raw = stage
		return info, node, nil
	default:
		info.DataVersion = DirectorVersionUnsupported
		info.ReadonlyReason = "未知的舞台数据版本，已原样保留只读；请在 3D 导演台里查看"
		return info, node, nil
	}
}
