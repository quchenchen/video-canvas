package canvasgraph

import "sort"

func directorKeyEase(value any) string {
	if value == "linear" {
		return "linear"
	}
	return "smooth"
}

// normalizeLegacyCharacterKeys 旧人物关键帧：t≥0，保留 x/z/yaw/t 与 ease，按 t 排序、限制数量。
func normalizeLegacyCharacterKeys(raw any) []any {
	items, _ := raw.([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		if row == nil {
			continue
		}
		t, okT := directorNumberIn(row["t"], 0, 1e6)
		x, okX := directorNumber(row["x"])
		z, okZ := directorNumber(row["z"])
		yaw, okYaw := directorNumber(row["yaw"])
		if !okT || !okX || !okZ || !okYaw {
			continue
		}
		out = append(out, map[string]any{
			"t": t, "x": clampDirectorNumber(x, -1e6, 1e6), "z": clampDirectorNumber(z, -1e6, 1e6),
			"yaw": clampDirectorNumber(yaw, -1e6, 1e6), "ease": directorKeyEase(row["ease"]),
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].(map[string]any)["t"].(float64) < out[j].(map[string]any)["t"].(float64)
	})
	if len(out) > DirectorMaxKeys {
		out = out[:DirectorMaxKeys]
	}
	return out
}

// normalizeLegacyCameraKeys 旧机位关键帧：t≥0，保留 x/y/z/yaw/pitch/fov/t 与 ease，按 t 排序。
func normalizeLegacyCameraKeys(raw any) []any {
	items, _ := raw.([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		if row == nil {
			continue
		}
		key := map[string]any{"ease": directorKeyEase(row["ease"])}
		valid := true
		for _, name := range []string{"t", "x", "y", "z", "yaw", "pitch", "fov"} {
			value, ok := directorNumber(row[name])
			if !ok || (name == "t" && value < 0) {
				valid = false
				break
			}
			switch name {
			case "t":
				value = clampDirectorNumber(value, 0, 1e6)
			case "fov":
				value = clampDirectorNumber(value, 1, 180)
			default:
				value = clampDirectorNumber(value, -1e6, 1e6)
			}
			key[name] = value
		}
		if valid {
			out = append(out, key)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].(map[string]any)["t"].(float64) < out[j].(map[string]any)["t"].(float64)
	})
	if len(out) > DirectorMaxKeys {
		out = out[:DirectorMaxKeys]
	}
	return out
}

func legacyCharacterShape(item any) bool {
	row := directorMap(item)
	if row == nil {
		return false
	}
	if _, ok := row["id"].(string); !ok {
		return false
	}
	for _, name := range []string{"x", "z", "yaw", "scale"} {
		if _, ok := directorNumber(row[name]); !ok {
			return false
		}
	}
	return true
}

func legacyPropShape(item any) bool {
	row := directorMap(item)
	if row == nil {
		return false
	}
	if _, ok := row["id"].(string); !ok {
		return false
	}
	for _, name := range []string{"x", "z", "yaw", "w", "h", "d"} {
		if _, ok := directorNumber(row[name]); !ok {
			return false
		}
	}
	return true
}

func legacyCameraShape(item any) bool {
	row := directorMap(item)
	if row == nil {
		return false
	}
	if _, ok := row["id"].(string); !ok {
		return false
	}
	for _, name := range []string{"x", "y", "z", "yaw", "pitch", "fov"} {
		if _, ok := directorNumber(row[name]); !ok {
			return false
		}
	}
	return true
}

func legacyItemsShape(items any, check func(any) bool) ([]any, bool) {
	list, ok := items.([]any)
	if !ok {
		return nil, false
	}
	for _, item := range list {
		if !check(item) {
			return nil, false
		}
	}
	return list, true
}

// normalizeLegacyScene 校验旧 DirectorScene（version 1、时长有限、三类对象结构完整），
// 规整时长、关键帧与引用；结构不对返回 false（调用方按默认场景处理）。
func normalizeLegacyScene(raw any) (map[string]any, bool) {
	scene := directorMap(raw)
	if scene == nil || scene["version"] != float64(1) {
		return nil, false
	}
	duration, ok := directorNumber(scene["duration"])
	if !ok {
		return nil, false
	}
	characters, okChars := legacyItemsShape(scene["characters"], legacyCharacterShape)
	props, okProps := legacyItemsShape(scene["props"], legacyPropShape)
	cameras, okCameras := legacyItemsShape(scene["cameras"], legacyCameraShape)
	if !okChars || !okProps || !okCameras {
		return nil, false
	}
	out := map[string]any{
		"version": float64(1), "duration": clampDirectorDuration(duration),
		"characters": legacyCharactersNormalized(characters),
		"props":      legacyPropsNormalized(props),
		"cameras":    legacyCamerasNormalized(cameras, characters),
	}
	out["activeCameraId"] = legacyActiveCameraID(scene["activeCameraId"], out["cameras"])
	if thumb := directorMap(scene["thumb"]); thumb != nil {
		if assetID, ok := directorAssetID(thumb["assetId"]); ok {
			if url, okURL := thumb["url"].(string); okURL && directorThumbURLSafe(url) {
				out["thumb"] = map[string]any{"assetId": assetID, "url": url}
			}
		}
	}
	return out, true
}

func legacyCharactersNormalized(items []any) []any {
	ids := map[string]bool{}
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		id := row["id"].(string)
		if _, dup := ids[id]; dup {
			continue
		}
		ids[id] = true
		rowCopy := deepCopy(row).(map[string]any)
		rowCopy["keys"] = normalizeLegacyCharacterKeys(row["keys"])
		if rowCopy["model"] != "male" && rowCopy["model"] != "female" {
			rowCopy["model"] = "male"
		}
		if rowCopy["name"] == nil {
			rowCopy["name"] = "角色"
		}
		if rowCopy["color"] == nil {
			rowCopy["color"] = directorActorColor
		}
		out = append(out, rowCopy)
	}
	return out
}

func legacyPropsNormalized(items []any) []any {
	out := make([]any, 0, len(items))
	for _, item := range items {
		out = append(out, deepCopy(item))
	}
	return out
}

func legacyCamerasNormalized(items []any, characters []any) []any {
	charIDs := map[string]bool{}
	for _, item := range characters {
		charIDs[directorString(directorMap(item)["id"])] = true
	}
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		rowCopy := deepCopy(row).(map[string]any)
		rowCopy["keys"] = normalizeLegacyCameraKeys(row["keys"])
		lookAt, ok := row["lookAt"].(string)
		if !ok || !charIDs[lookAt] {
			delete(rowCopy, "lookAt")
		}
		if rowCopy["name"] == nil {
			rowCopy["name"] = "机位"
		}
		if rowCopy["aspect"] == nil {
			rowCopy["aspect"] = "16:9"
		}
		out = append(out, rowCopy)
	}
	return out
}

func legacyActiveCameraID(raw any, cameras any) string {
	list, _ := cameras.([]any)
	id, _ := raw.(string)
	for _, item := range list {
		if directorString(directorMap(item)["id"]) == id && id != "" {
			return id
		}
	}
	if len(list) > 0 {
		return directorString(directorMap(list[0])["id"])
	}
	return ""
}

func legacyCameraPosition(row map[string]any) [3]float64 {
	return [3]float64{clampLegacyCoordinate(row["x"]), clampLegacyCoordinate(row["y"]), clampLegacyCoordinate(row["z"])}
}

func legacyActorFrom(row map[string]any) map[string]any {
	id, _ := directorRecordID(row["id"])
	model := "male"
	if row["model"] == "female" {
		model = "female"
	}
	pose := directorString(row["pose"])
	if _, ok := legacyPosePresets[pose]; !ok {
		pose = "stand"
	}
	scale := clampLegacyScale(row["scale"])
	x := clampLegacyCoordinate(row["x"])
	z := clampLegacyCoordinate(row["z"])
	yaw := clampLegacyRadians(row["yaw"])
	name, _ := directorText(row["name"], 128)
	if name == "" {
		name = "角色"
	}
	color, _ := directorText(row["color"], 64)
	if color == "" {
		color = directorActorColor
	}
	actor := map[string]any{
		"id": id, "label": name, "color": color,
		"position": []any{x, 0.0, z}, "rotationY": yaw,
		"height": directorFigureHeight(model) * scale, "uniformScale": scale,
		"posePreset": legacyPosePresets[pose], "legacyPose": pose,
		"figureModel": model, "keys": normalizeLegacyCharacterKeys(row["keys"]),
	}
	if row["hidden"] == true {
		actor["visible"] = false
	}
	if row["locked"] == true {
		actor["locked"] = true
	}
	return actor
}

func legacyCameraFrom(row map[string]any, actorIDs map[string]bool) map[string]any {
	id, _ := directorRecordID(row["id"])
	position := legacyCameraPosition(row)
	yaw := clampLegacyNumber(row["yaw"])
	pitch := clampLegacyNumber(row["pitch"])
	fov, _ := directorNumber(row["fov"])
	fov = clampDirectorNumber(fov, 10, 120)
	name, _ := directorText(row["name"], 128)
	if name == "" {
		name = "机位"
	}
	camera := map[string]any{
		"id": id, "label": name,
		"position": []any{position[0], position[1], position[2]},
		"target":   cameraTargetFromAngles(position, yaw, pitch),
		"fov":      fov, "aspectRatio": directorAspectValue(row["aspect"]),
		"keys": normalizeLegacyCameraKeys(row["keys"]),
	}
	if lookAt, ok := row["lookAt"].(string); ok && actorIDs[lookAt] {
		camera["lookAt"] = lookAt
	}
	return camera
}

func legacyPropFrom(row map[string]any) map[string]any {
	id, _ := directorRecordID(row["id"])
	shape := directorString(row["shape"])
	label, _ := directorText(row["name"], 128)
	if label == "" {
		label = "道具"
	}
	x := clampLegacyCoordinate(row["x"])
	z := clampLegacyCoordinate(row["z"])
	rotationY := clampLegacyRadians(row["yaw"])
	width, _ := directorNumber(row["w"])
	height, _ := directorNumber(row["h"])
	depth, _ := directorNumber(row["d"])
	width = clampDirectorNumber(width, 0.001, 1e6)
	height = clampDirectorNumber(height, 0.001, 1e6)
	depth = clampDirectorNumber(depth, 0.001, 1e6)
	prop := map[string]any{
		"id": id, "label": label, "kind": shape, "position": []any{x, 0.0, z},
		"rotation": []any{0.0, rotationY, 0.0}, "size": []any{width, height, depth},
		"color": directorPropColor,
	}
	if row["hidden"] == true {
		prop["visible"] = false
	}
	if row["locked"] == true {
		prop["locked"] = true
	}
	return prop
}

func firstUniqueDirectorIDs(items []any, limit int, convert func(map[string]any) (map[string]any, bool)) []any {
	seen := map[string]bool{}
	out := make([]any, 0, limit)
	for _, item := range items {
		if len(out) >= limit {
			break
		}
		row := directorMap(item)
		if row == nil {
			continue
		}
		converted, ok := convert(row)
		if !ok {
			continue
		}
		id := directorString(converted["id"])
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = true
		out = append(out, converted)
	}
	return out
}

// legacySceneToStage3D 把规整过的旧场景转成 v2；保留精确姿势、身高/缩放与机位/人物关键帧。
func legacySceneToStage3D(scene map[string]any) map[string]any {
	duration, _ := directorNumber(scene["duration"])
	actors := legacyDirectorActors(scene)
	actorIDs := map[string]bool{}
	for _, item := range actors {
		actorIDs[directorString(directorMap(item)["id"])] = true
	}
	cameras := legacyDirectorCameras(scene, actorIDs)
	props := legacyDirectorProps(scene)
	state := map[string]any{
		"version": float64(2), "duration": clampDirectorDuration(duration),
		"activeCameraId": legacyActiveCameraFromStage(scene, cameras),
		"actors":         actors, "cameras": cameras, "props": props,
	}
	if thumb := legacySceneThumb(scene); thumb != nil {
		state["thumb"] = thumb
	}
	return state
}

func legacyDirectorActors(scene map[string]any) []any {
	rawActors, _ := scene["characters"].([]any)
	return firstUniqueDirectorIDs(rawActors, DirectorMaxActors, func(row map[string]any) (map[string]any, bool) {
		if _, ok := directorRecordID(row["id"]); !ok {
			return nil, false
		}
		return legacyActorFrom(row), true
	})
}

func legacyDirectorCameras(scene map[string]any, actorIDs map[string]bool) []any {
	rawCameras, _ := scene["cameras"].([]any)
	return firstUniqueDirectorIDs(rawCameras, DirectorMaxCameras, func(row map[string]any) (map[string]any, bool) {
		if _, ok := directorRecordID(row["id"]); !ok {
			return nil, false
		}
		return legacyCameraFrom(row, actorIDs), true
	})
}

func legacyDirectorProps(scene map[string]any) []any {
	rawProps, _ := scene["props"].([]any)
	return firstUniqueDirectorIDs(rawProps, DirectorMaxProps, func(row map[string]any) (map[string]any, bool) {
		if _, ok := directorRecordID(row["id"]); !ok {
			return nil, false
		}
		kind := directorString(row["shape"])
		if !directorPropKinds[kind] || kind == "glb" {
			return nil, false
		}
		return legacyPropFrom(row), true
	})
}

func legacyActiveCameraFromStage(scene map[string]any, cameras []any) string {
	active := directorString(scene["activeCameraId"])
	cameraIDs := map[string]bool{}
	for _, item := range cameras {
		cameraIDs[directorString(directorMap(item)["id"])] = true
	}
	if active != "" && !cameraIDs[active] {
		active = ""
	}
	if active == "" && len(cameras) > 0 {
		active = directorString(directorMap(cameras[0])["id"])
	}
	return active
}

func legacySceneThumb(scene map[string]any) map[string]any {
	thumb := directorMap(scene["thumb"])
	if thumb == nil {
		return nil
	}
	assetID, ok := directorAssetID(thumb["assetId"])
	if !ok {
		return nil
	}
	url, okURL := thumb["url"].(string)
	if !okURL || !directorThumbURLSafe(url) {
		return nil
	}
	return map[string]any{"assetId": assetID, "url": url}
}
