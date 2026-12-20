package canvasgraph

import (
	"bytes"
	"encoding/json"
	"math"
	"sort"
	"strings"
)

func (e *directorEditor) applyStage(op *directorStageOp) error {
	if err := applyStageDuration(e.state, op.Duration); err != nil {
		return err
	}
	if err := applyNullableEnumField(e.state, "lightingPreset", op.LightingPreset, directorLightingPresets); err != nil {
		return err
	}
	if err := applyStageGrid(e.state, op.ShowGrid); err != nil {
		return err
	}
	if err := applyNullableTextField(e.state, "scenePrompt", op.ScenePrompt, directorMaxText); err != nil {
		return err
	}
	if err := e.applyActiveCamera(op.ActiveCameraID); err != nil {
		return err
	}
	if err := e.applyCameraRef(op.StartCameraID, "startCameraId", "startCameraId"); err != nil {
		return err
	}
	if err := e.applyCameraRef(op.EndCameraID, "endCameraId", "endCameraId"); err != nil {
		return err
	}
	if err := applyNullableEnumField(e.state, "cameraMoveEasing", op.CameraMoveEasing, directorMoveEasings); err != nil {
		return err
	}
	if err := applyNullableNumberField(e.state, "keyLightAngle", op.KeyLightAngle, -1e6, 1e6); err != nil {
		return err
	}
	return applyNullableNumberField(e.state, "ambientIntensity", op.AmbientIntensity, -1e6, 1e6)
}

func applyStageDuration(state map[string]any, raw *float64) error {
	if raw == nil {
		return nil
	}
	duration := *raw
	if !directorFinite(duration) || duration < directorMinDur || duration > directorMaxDur ||
		math.Abs(duration*2-math.Round(duration*2)) > 1e-9 {
		return directorInvalid("duration 需为 1–15 秒且按 0.5 秒步进")
	}
	state["duration"] = duration
	return nil
}

func applyNullableEnumField(state map[string]any, key string, raw json.RawMessage, allowed map[string]bool) error {
	text, present, clearField, err := directorNullableEnum(raw, allowed, key)
	if err != nil || !present {
		return err
	}
	if clearField {
		delete(state, key)
	} else {
		state[key] = text
	}
	return nil
}

func applyNullableTextField(state map[string]any, key string, raw json.RawMessage, limit int) error {
	text, present, clearField, err := directorNullableText(raw, limit, key)
	if err != nil || !present {
		return err
	}
	if clearField {
		delete(state, key)
	} else {
		state[key] = text
	}
	return nil
}

func applyNullableNumberField(state map[string]any, key string, raw json.RawMessage, lower, upper float64) error {
	number, present, clearField, err := directorNullableNumber(raw, lower, upper, key)
	if err != nil || !present {
		return err
	}
	if clearField {
		delete(state, key)
	} else {
		state[key] = number
	}
	return nil
}

func applyStageGrid(state map[string]any, raw json.RawMessage) error {
	if len(raw) == 0 {
		return nil
	}
	trimmed := bytes.TrimSpace(raw)
	if bytes.Equal(trimmed, []byte("null")) {
		delete(state, "showGrid")
		return nil
	}
	var show bool
	if json.Unmarshal(trimmed, &show) != nil {
		return directorInvalid("showGrid 需为 true、false 或 null")
	}
	state["showGrid"] = show
	return nil
}

func (e *directorEditor) applyActiveCamera(raw json.RawMessage) error {
	if len(raw) == 0 {
		return nil
	}
	cameras := stageList(e.state, "cameras")
	requested := ""
	if !bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		var value string
		if json.Unmarshal(raw, &value) != nil {
			return directorInvalid("activeCameraId 需为机位 id 字符串或 null")
		}
		requested = value
	}
	if requested == "" {
		if len(cameras) == 0 {
			e.state["activeCameraId"] = ""
			return nil
		}
		requested = directorString(directorMap(cameras[0])["id"])
	}
	if findStageItem(cameras, requested) < 0 {
		return directorInvalid("activeCameraId %q 不是已有相机", requested)
	}
	e.state["activeCameraId"] = requested
	return nil
}

func (e *directorEditor) applyCameraRef(raw json.RawMessage, key, name string) error {
	if len(raw) == 0 {
		return nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		delete(e.state, key)
		return nil
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return directorInvalid("%s 需为机位 id 字符串或 null", name)
	}
	if value == "" {
		delete(e.state, key)
		return nil
	}
	if findStageItem(stageList(e.state, "cameras"), value) < 0 {
		return directorInvalid("%s %q 不是已有相机", name, value)
	}
	e.state[key] = value
	return nil
}

func directorOptionalStringPtr(value *string, limit int, what string) (string, bool, error) {
	if value == nil {
		return "", false, nil
	}
	text, ok := directorText(*value, limit)
	if !ok {
		return "", false, directorInvalid("%s需为不超过 %d 字的文本", what, limit)
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return "", false, directorInvalid("%s不能为空", what)
	}
	return text, true, nil
}

func directorModelValue(raw *string) (string, error) {
	if raw == nil {
		return "male", nil
	}
	if *raw != "male" && *raw != "female" {
		return "", directorInvalid("figureModel 只能是 male 或 female")
	}
	return *raw, nil
}

func directorPoseValue(raw *string) (string, error) {
	if raw == nil {
		return "idle", nil
	}
	if !directorPosePresets[*raw] {
		return "", directorInvalid("posePreset 取值不合法，可选 idle / walk / run / sit / dialogue / action / crouch / point / stand / talk / armsCrossed / wave / raiseHand / lookBack / lying")
	}
	return *raw, nil
}

func directorPositiveNumber(value *float64, what string) (float64, bool, error) {
	if value == nil {
		return 0, false, nil
	}
	if !directorFinite(*value) || *value <= 0 || *value > 1e6 {
		return 0, false, directorInvalid("%s 需为大于 0 且不超过 1000000 的数字", what)
	}
	return *value, true, nil
}

func directorBoundedNumber(value *float64, what string) (float64, bool, error) {
	if value == nil {
		return 0, false, nil
	}
	if !directorFinite(*value) || math.Abs(*value) > 1e6 {
		return 0, false, directorInvalid("%s 超出允许范围", what)
	}
	return *value, true, nil
}

func parseDirectorPoseJoints(raw json.RawMessage) (map[string]any, bool, error) {
	if len(raw) == 0 {
		return nil, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, true, nil
	}
	var object map[string]any
	if json.Unmarshal(raw, &object) != nil || object == nil {
		return nil, false, directorInvalid("poseJoints 需为对象或 null")
	}
	out := make(map[string]any, len(object))
	for key, value := range object {
		if !directorPoseJointNames[key] {
			return nil, false, directorInvalid("poseJoints 不支持字段 %q", key)
		}
		number, ok := directorNumberIn(value, -1e6, 1e6)
		if !ok {
			return nil, false, directorInvalid("poseJoints.%s 需为有限数字", key)
		}
		out[key] = number
	}
	return out, false, nil
}

func parseDirectorKeys(raw json.RawMessage, camera bool, what string) ([]any, error) {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return []any{}, nil
	}
	var items []any
	if json.Unmarshal(raw, &items) != nil {
		return nil, directorInvalid("%s 需为关键帧数组或 null", what)
	}
	if len(items) > DirectorMaxKeys {
		return nil, directorInvalid("%s 最多 %d 个关键帧", what, DirectorMaxKeys)
	}
	numbers, allowed := directorKeyFields(camera)
	out := make([]any, 0, len(items))
	for index, item := range items {
		key, err := parseDirectorKeyItem(item, index, numbers, allowed, camera, what)
		if err != nil {
			return nil, err
		}
		out = append(out, key)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].(map[string]any)["t"].(float64) < out[j].(map[string]any)["t"].(float64)
	})
	return out, nil
}

func directorKeyFields(camera bool) ([]string, map[string]bool) {
	numbers := []string{"t", "x", "z", "yaw"}
	allowed := map[string]bool{"t": true, "x": true, "z": true, "yaw": true, "ease": true}
	if camera {
		numbers = append(numbers, "y", "pitch", "fov")
		for _, name := range []string{"y", "pitch", "fov"} {
			allowed[name] = true
		}
	}
	return numbers, allowed
}

func parseDirectorKeyItem(item any, index int, numbers []string, allowed map[string]bool, camera bool, what string) (map[string]any, error) {
	row := directorMap(item)
	if row == nil {
		return nil, directorInvalid("%s 第 %d 项需为对象", what, index+1)
	}
	for key := range row {
		if !allowed[key] {
			return nil, directorInvalid("%s 第 %d 项包含不支持字段 %q", what, index+1, key)
		}
	}
	keyData := map[string]any{"ease": "smooth"}
	for _, name := range numbers {
		value, ok := directorNumberIn(row[name], -1e6, 1e6)
		if !ok {
			return nil, directorInvalid("%s 第 %d 项的 %s 需为有限数字", what, index+1, name)
		}
		keyData[name] = value
	}
	if keyData["t"].(float64) < 0 {
		return nil, directorInvalid("%s 第 %d 项的 t 不能小于 0", what, index+1)
	}
	if camera {
		fov := keyData["fov"].(float64)
		if fov < 1 || fov > 180 {
			return nil, directorInvalid("%s 第 %d 项的 fov 需在 1–180 之间", what, index+1)
		}
	}
	if ease, ok := row["ease"]; ok {
		text, okText := ease.(string)
		if !okText || (text != "smooth" && text != "linear") {
			return nil, directorInvalid("%s 第 %d 项的 ease 只能是 smooth 或 linear", what, index+1)
		}
		keyData["ease"] = text
	}
	return keyData, nil
}
