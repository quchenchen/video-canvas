package canvasgraph

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

func parseAgentAspect(raw json.RawMessage) (any, error) {
	if len(raw) == 0 {
		return "16:9", nil
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return nil, directorInvalid("aspectRatio 需为预设、\"宽:高\" 或 0.05–20 的数字")
	}
	switch typed := value.(type) {
	case string:
		ratio, ok := parseAgentAspectString(typed)
		if !ok {
			return nil, directorInvalid("aspectRatio 需为预设、\"宽:高\" 或 0.05–20 的数字")
		}
		return ratio, nil
	case float64:
		if !directorFinite(typed) || typed < directorMinAspect || typed > directorMaxAspect {
			return nil, directorInvalid("aspectRatio 数值需在 0.05–20 之间")
		}
		return typed, nil
	default:
		return nil, directorInvalid("aspectRatio 需为预设、\"宽:高\" 或 0.05–20 的数字")
	}
}

func parseAgentAspectString(text string) (any, bool) {
	switch text {
	case "16:9", "9:16", "1:1", "4:3", "21:9":
		return text, true
	}
	if len(text) > 32 {
		return nil, false
	}
	widthText, heightText, ok := strings.Cut(text, ":")
	if !ok || strings.TrimSpace(widthText) != widthText || strings.TrimSpace(heightText) != heightText {
		return nil, false
	}
	width, widthErr := strconv.ParseFloat(widthText, 64)
	height, heightErr := strconv.ParseFloat(heightText, 64)
	if widthErr != nil || heightErr != nil || width <= 0 || height <= 0 || !directorFinite(width) || !directorFinite(height) {
		return nil, false
	}
	ratio := width / height
	if ratio < directorMinAspect || ratio > directorMaxAspect {
		return nil, false
	}
	return ratio, true
}

func (e *directorEditor) actorExists(id string) bool {
	return findStageItem(stageList(e.state, "actors"), id) >= 0
}

func parseLookAt(raw json.RawMessage, actorExists func(string) bool) (string, bool, bool, error) {
	if len(raw) == 0 {
		return "", false, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", true, true, nil
	}
	var actorID string
	if json.Unmarshal(raw, &actorID) != nil {
		return "", false, false, directorInvalid("lookAt 需为人物 id 字符串或 null")
	}
	if _, ok := directorRecordID(actorID); !ok {
		return "", false, false, directorInvalid("lookAt 需为合法的人物 id")
	}
	if !actorExists(actorID) {
		return "", false, false, directorInvalid("lookAt 指向的人物 %q 不存在", actorID)
	}
	return actorID, true, false, nil
}

func (e *directorEditor) applyAddCamera(op *directorCameraOp) error {
	cameras := stageList(e.state, "cameras")
	if len(cameras) >= DirectorMaxCameras {
		return directorInvalid("机位最多 %d 个，当前已满", DirectorMaxCameras)
	}
	id, err := e.newObjectID(op.ID, cameras, "c_")
	if err != nil {
		return err
	}
	position, err := directorVec3Raw(op.Position, false, "position")
	if err != nil {
		return err
	}
	target, err := directorVec3Raw(op.Target, false, "target")
	if err != nil {
		return err
	}
	label := "机位"
	if text, set, err := directorOptionalStringPtr(op.Label, 128, "label"); err != nil {
		return err
	} else if set {
		label = text
	}
	fov := 50.0
	if op.Fov != nil {
		if !directorFinite(*op.Fov) || *op.Fov < 10 || *op.Fov > 120 {
			return directorInvalid("fov 需在 10–120 之间")
		}
		fov = *op.Fov
	}
	aspect, err := parseAgentAspect(op.AspectRatio)
	if err != nil {
		return err
	}
	camera := map[string]any{
		"id": id, "label": label, "position": position, "target": target,
		"fov": fov, "aspectRatio": aspect, "keys": []any{},
	}
	lookAt, lookAtPresent, _, lookAtErr := parseLookAt(op.LookAt, e.actorExists)
	if lookAtErr != nil {
		return lookAtErr
	}
	if lookAtPresent {
		camera["lookAt"] = lookAt
	}
	if err := applyOptionalCameraExtras(camera, op, false); err != nil {
		return err
	}
	keys, err := parseDirectorKeys(op.Keys, true, "keys")
	if err != nil {
		return err
	}
	camera["keys"] = keys
	e.state["cameras"] = append(cameras, camera)
	return nil
}

func applyOptionalCameraExtras(camera map[string]any, op *directorCameraOp, allowClear bool) error {
	if len(op.FocalLengthMm) > 0 {
		if number, present, clearField, err := directorNullableNumber(op.FocalLengthMm, 0.01, 1e6, "focalLengthMm"); err != nil {
			return err
		} else if present {
			if clearField {
				if allowClear {
					delete(camera, "focalLengthMm")
				}
			} else {
				camera["focalLengthMm"] = number
			}
		}
	}
	if text, present, clearField, err := directorNullableText(op.ShotPreset, directorMaxField, "shotPreset"); err != nil {
		return err
	} else if present {
		if clearField {
			delete(camera, "shotPreset")
		} else {
			camera["shotPreset"] = text
		}
	}
	return nil
}

func (e *directorEditor) applyUpdateCamera(op *directorCameraOp) error {
	cameras := stageList(e.state, "cameras")
	_, camera, err := e.requireItem(cameras, op.ID, "机位")
	if err != nil {
		return err
	}
	if err := applyOptionalStringField(camera, "label", op.Label, 128); err != nil {
		return err
	}
	if err := applyCameraGeometry(camera, op); err != nil {
		return err
	}
	if err := applyCameraLookAt(camera, op.LookAt, e.actorExists); err != nil {
		return err
	}
	if err := applyOptionalCameraExtras(camera, op, true); err != nil {
		return err
	}
	if len(op.Keys) > 0 {
		keys, err := parseDirectorKeys(op.Keys, true, "keys")
		if err != nil {
			return err
		}
		camera["keys"] = keys
	}
	return nil
}

func applyCameraGeometry(camera map[string]any, op *directorCameraOp) error {
	if err := applyOptionalVec3Field(camera, "position", op.Position, false); err != nil {
		return err
	}
	if err := applyOptionalVec3Field(camera, "target", op.Target, false); err != nil {
		return err
	}
	if err := applyCameraFov(camera, op.Fov); err != nil {
		return err
	}
	if len(op.AspectRatio) == 0 {
		return nil
	}
	aspect, err := parseAgentAspect(op.AspectRatio)
	if err != nil {
		return err
	}
	camera["aspectRatio"] = aspect
	return nil
}

func applyCameraFov(camera map[string]any, fov *float64) error {
	if fov == nil {
		return nil
	}
	if !directorFinite(*fov) || *fov < 10 || *fov > 120 {
		return directorInvalid("fov 需在 10–120 之间")
	}
	camera["fov"] = *fov
	return nil
}

func applyCameraLookAt(camera map[string]any, raw json.RawMessage, actorExists func(string) bool) error {
	lookAt, present, clearField, err := parseLookAt(raw, actorExists)
	if err != nil || !present {
		return err
	}
	if clearField {
		delete(camera, "lookAt")
	} else {
		camera["lookAt"] = lookAt
	}
	return nil
}

func (e *directorEditor) applyAddProp(op *directorPropOp) error {
	props := stageList(e.state, "props")
	if len(props) >= DirectorMaxProps {
		return directorInvalid("道具最多 %d 个，当前已满", DirectorMaxProps)
	}
	id, err := e.newObjectID(op.ID, props, "p_")
	if err != nil {
		return err
	}
	if op.Kind == nil {
		return directorInvalid("add_prop 需要 kind")
	}
	if !directorPropKinds[*op.Kind] || (*op.Kind == "glb" && op.glbAssetID == "") {
		return directorInvalid("kind 取值不合法（glb 道具需先通过资产导入或使用 add_sculta 建模）")
	}
	position, err := directorVec3Raw(op.Position, false, "position")
	if err != nil {
		return err
	}
	rotation := []any{0.0, 0.0, 0.0}
	if value, set, err := directorOptionalVec3(op.Rotation, false, "rotation"); err != nil {
		return err
	} else if set {
		rotation = value
	}
	size := []any{1.0, 1.0, 1.0}
	if value, set, err := directorOptionalVec3(op.Size, true, "size"); err != nil {
		return err
	} else if set {
		size = value
	}
	label := "道具"
	if text, set, err := directorOptionalStringPtr(op.Label, 128, "label"); err != nil {
		return err
	} else if set {
		label = text
	}
	color := directorPropColor
	if text, set, err := directorOptionalStringPtr(op.Color, 64, "color"); err != nil {
		return err
	} else if set {
		color = text
	}
	prop := map[string]any{
		"id": id, "label": label, "kind": *op.Kind, "position": position,
		"rotation": rotation, "size": size, "color": color,
	}
	if op.glbAssetID != "" {
		prop["glbAssetId"] = op.glbAssetID
	}
	applyDirectorFlags(prop, op.Visible, op.Locked)
	e.state["props"] = append(props, prop)
	return nil
}

func (e *directorEditor) applyUpdateProp(op *directorPropOp) error {
	props := stageList(e.state, "props")
	_, prop, err := e.requireItem(props, op.ID, "道具")
	if err != nil {
		return err
	}
	if err := applyOptionalStringField(prop, "label", op.Label, 128); err != nil {
		return err
	}
	if err := applyOptionalStringField(prop, "color", op.Color, 64); err != nil {
		return err
	}
	if err := applyPropKind(prop, op.Kind); err != nil {
		return err
	}
	if err := applyOptionalVec3Field(prop, "position", op.Position, false); err != nil {
		return err
	}
	if err := applyOptionalVec3Field(prop, "rotation", op.Rotation, false); err != nil {
		return err
	}
	if len(op.Size) > 0 {
		size, err := directorVec3Raw(op.Size, true, "size")
		if err != nil {
			return err
		}
		prop["size"] = size
		delete(prop, "scale")
	}
	applyDirectorFlags(prop, op.Visible, op.Locked)
	return nil
}

func applyPropKind(prop map[string]any, kind *string) error {
	if kind == nil {
		return nil
	}
	if !directorPropKinds[*kind] {
		return directorInvalid("kind 取值不合法")
	}
	previous := directorString(prop["kind"])
	if *kind == "glb" && previous != "glb" {
		return directorInvalid("glb 道具需先通过资产导入，暂不能由小镜改成本地 GLB")
	}
	if *kind != "glb" && previous == "glb" {
		delete(prop, "glbAssetId")
	}
	prop["kind"] = *kind
	return nil
}

func (e *directorEditor) applyRemove(op *directorRemoveOp) error {
	switch op.Op {
	case "remove_actor":
		return e.removeActor(op.ID)
	case "remove_camera":
		return e.removeCamera(op.ID)
	case "remove_prop":
		return e.removeProp(op.ID)
	default:
		return directorInvalid("不认识的删除操作 %q", op.Op)
	}
}

func removeStageItem(state map[string]any, key, id string) ([]any, error) {
	list := stageList(state, key)
	index := findStageItem(list, id)
	if index < 0 {
		return nil, directorInvalid("对象 %q 不存在", id)
	}
	remaining := append(append([]any{}, list[:index]...), list[index+1:]...)
	state[key] = remaining
	return remaining, nil
}

func (e *directorEditor) removeActor(id string) error {
	if _, err := removeStageItem(e.state, "actors", id); err != nil {
		return err
	}
	cleared := 0
	for _, item := range stageList(e.state, "cameras") {
		camera := directorMap(item)
		if directorString(camera["lookAt"]) == id {
			delete(camera, "lookAt")
			cleared++
		}
	}
	if cleared > 0 {
		e.warn("删除人物 %s 时清除了 %d 台机位的 lookAt 引用", id, cleared)
	}
	return nil
}

func (e *directorEditor) removeProp(id string) error {
	_, err := removeStageItem(e.state, "props", id)
	return err
}

func (e *directorEditor) removeCamera(id string) error {
	remaining, err := removeStageItem(e.state, "cameras", id)
	if err != nil {
		return err
	}
	e.fixActiveCameraAfterRemoval(id, remaining)
	for _, key := range []string{"startCameraId", "endCameraId"} {
		if directorString(e.state[key]) == id {
			delete(e.state, key)
		}
	}
	e.removeCameraSnapshots(id)
	e.warn("删除机位 %s 后请检查 A→B 起止机位设置", id)
	return nil
}

func (e *directorEditor) fixActiveCameraAfterRemoval(id string, remaining []any) {
	ids := map[string]bool{}
	for _, item := range remaining {
		ids[directorString(directorMap(item)["id"])] = true
	}
	active := directorString(e.state["activeCameraId"])
	if len(remaining) == 0 {
		e.state["activeCameraId"] = ""
		return
	}
	if active == id || active == "" || !ids[active] {
		e.state["activeCameraId"] = directorString(directorMap(remaining[0])["id"])
	}
}

func (e *directorEditor) removeCameraSnapshots(id string) {
	list := stageList(e.state, "snapshots")
	if len(list) == 0 {
		return
	}
	kept := make([]any, 0, len(list))
	removed := 0
	for _, item := range list {
		if directorString(directorMap(item)["cameraId"]) == id {
			removed++
			continue
		}
		kept = append(kept, item)
	}
	if removed == 0 {
		return
	}
	if len(kept) == 0 {
		delete(e.state, "snapshots")
	} else {
		e.state["snapshots"] = kept
	}
	e.warn("删除机位 %s 时一并移除了 %d 条失效快照引用", id, removed)
}
