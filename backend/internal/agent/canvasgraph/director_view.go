package canvasgraph

// directorStageView 返回舞台全局设置（隐藏资产 ID 与缩略图地址，只给是否已有与快照元数据）。
func directorStageView(state map[string]any) map[string]any {
	stage := map[string]any{
		"duration":       state["duration"],
		"activeCameraId": directorString(state["activeCameraId"]),
	}
	for _, key := range []string{"presetId", "lightingPreset", "showGrid", "startCameraId", "endCameraId",
		"cameraMoveEasing", "scenePrompt", "keyLightAngle", "ambientIntensity"} {
		if value, exists := state[key]; exists && value != nil {
			stage[key] = value
		}
	}
	if asset, ok := state["glbAssetId"].(string); ok && asset != "" {
		stage["hasGlb"] = true
	}
	if asset, ok := state["backdropAssetId"].(string); ok && asset != "" {
		stage["hasBackdrop"] = true
	}
	return stage
}

func directorSnapshotsView(state map[string]any) []any {
	items, _ := state["snapshots"].([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		if row == nil {
			continue
		}
		out = append(out, map[string]any{
			"id": directorString(row["id"]), "cameraId": directorString(row["cameraId"]),
			"label": directorString(row["label"]), "createdAt": directorString(row["createdAt"]),
			"hasAsset": directorString(row["assetId"]) != "",
		})
	}
	return out
}

func directorActorBrief(row map[string]any) map[string]any {
	keys, _ := row["keys"].([]any)
	brief := map[string]any{
		"id": directorString(row["id"]), "label": directorString(row["label"]),
		"figureModel": directorString(row["figureModel"]), "posePreset": directorString(row["posePreset"]),
		"position": row["position"], "rotationY": row["rotationY"], "height": row["height"],
		"keyCount": len(keys),
	}
	if color := directorString(row["color"]); color != "" {
		brief["color"] = color
	}
	if row["visible"] == false {
		brief["visible"] = false
	}
	if row["locked"] == true {
		brief["locked"] = true
	}
	return brief
}

func directorCameraBrief(row map[string]any) map[string]any {
	keys, _ := row["keys"].([]any)
	brief := map[string]any{
		"id": directorString(row["id"]), "label": directorString(row["label"]),
		"position": row["position"], "target": row["target"], "fov": row["fov"],
		"aspectRatio": row["aspectRatio"], "keyCount": len(keys),
	}
	if lookAt := directorString(row["lookAt"]); lookAt != "" {
		brief["lookAt"] = lookAt
	}
	if directorString(row["lastCaptureAssetId"]) != "" {
		brief["hasCapture"] = true
	}
	return brief
}

func directorPropBrief(row map[string]any) map[string]any {
	brief := map[string]any{
		"id": directorString(row["id"]), "label": directorString(row["label"]),
		"kind": directorString(row["kind"]), "position": row["position"],
		"rotation": row["rotation"], "size": row["size"],
	}
	if color := directorString(row["color"]); color != "" {
		brief["color"] = color
	}
	if row["visible"] == false {
		brief["visible"] = false
	}
	if row["locked"] == true {
		brief["locked"] = true
	}
	if directorString(row["glbAssetId"]) != "" {
		brief["hasGlb"] = true
	}
	return brief
}

func directorBriefList(state map[string]any, key string, convert func(map[string]any) map[string]any) []any {
	items, _ := state[key].([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		if row := directorMap(item); row != nil {
			out = append(out, convert(row))
		}
	}
	return out
}

// DirectorSummaryView 生成导演台摘要：数量、全局设置、人物/机位/道具的简要清单。
func DirectorSummaryView(state map[string]any) map[string]any {
	snapshots, _ := state["snapshots"].([]any)
	return map[string]any{
		"duration": state["duration"],
		"counts": map[string]int{
			"actors": lenValue(state["actors"]), "cameras": lenValue(state["cameras"]),
			"props": lenValue(state["props"]), "snapshots": len(snapshots),
		},
		"limits": map[string]int{
			"actors": DirectorMaxActors, "cameras": DirectorMaxCameras,
			"props": DirectorMaxProps, "snapshots": DirectorMaxSnapshots,
		},
		"stage":   directorStageView(state),
		"actors":  directorBriefList(state, "actors", directorActorBrief),
		"cameras": directorBriefList(state, "cameras", directorCameraBrief),
		"props":   directorBriefList(state, "props", directorPropBrief),
	}
}

func lenValue(value any) int {
	items, _ := value.([]any)
	return len(items)
}

func directorFullActors(state map[string]any) []any {
	items, _ := state["actors"].([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		if row := directorMap(item); row != nil {
			out = append(out, deepCopy(row))
		}
	}
	return out
}

func directorFullCameras(state map[string]any) []any {
	items, _ := state["cameras"].([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		if row == nil {
			continue
		}
		rowCopy := deepCopy(row).(map[string]any)
		if asset := directorString(rowCopy["lastCaptureAssetId"]); asset != "" {
			delete(rowCopy, "lastCaptureAssetId")
			rowCopy["hasCapture"] = true
		}
		out = append(out, rowCopy)
	}
	return out
}

func directorFullProps(state map[string]any) []any {
	items, _ := state["props"].([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		row := directorMap(item)
		if row == nil {
			continue
		}
		rowCopy := deepCopy(row).(map[string]any)
		if asset := directorString(rowCopy["glbAssetId"]); asset != "" {
			delete(rowCopy, "glbAssetId")
			rowCopy["hasGlb"] = true
		}
		out = append(out, rowCopy)
	}
	return out
}

// DirectorView 生成给模型看的导演台详情；section 为 summary / actors / cameras / props / stage。
func DirectorView(info *DirectorNodeInfo, section string) (map[string]any, error) {
	if section == "" {
		section = "summary"
	}
	if section != "summary" && section != "actors" && section != "cameras" && section != "props" && section != "stage" {
		return nil, directorInvalid("section 只能是 summary、actors、cameras、props 或 stage")
	}
	base := map[string]any{
		"nodeId": info.NodeID, "label": info.Label, "dataVersion": info.DataVersion,
		"editable": info.Editable, "migratesOnEdit": info.MigratesOnEdit,
	}
	if info.ReadonlyReason != "" {
		base["readonlyReason"] = info.ReadonlyReason
	}
	if info.State == nil {
		return directorRawSummary(info, section, base)
	}
	switch section {
	case "summary":
		for key, value := range DirectorSummaryView(info.State) {
			base[key] = value
		}
	case "actors":
		base["actors"] = directorFullActors(info.State)
	case "cameras":
		base["cameras"] = directorFullCameras(info.State)
	case "props":
		base["props"] = directorFullProps(info.State)
	case "stage":
		base["stage"] = directorStageView(info.State)
		base["snapshots"] = directorSnapshotsView(info.State)
	}
	return base, nil
}

// directorDetailData 是 canvas_get_state 读导演台节点时返回的摘要：不把整份舞台原文塞给模型，
// 也不暴露素材 id/地址；完整分区详情走 DirectorView。
func directorDetailData(g *Graph, nodeID string) map[string]any {
	info, _, err := InspectDirector(g, nodeID)
	if err != nil || info == nil {
		return map[string]any{"kind": KindDirector}
	}
	view, err := DirectorView(info, "summary")
	if err != nil {
		return map[string]any{"kind": KindDirector, "label": info.Label, "dataVersion": info.DataVersion}
	}
	return map[string]any{"kind": KindDirector, "label": info.Label, "director": view}
}

// directorRawSummary 处理 v1 / 未知原文：只返回可安全展示的摘要，不提供可编辑状态。
func directorRawSummary(info *DirectorNodeInfo, section string, base map[string]any) (map[string]any, error) {
	if section != "summary" {
		return nil, directorInvalid("该导演台当前只读，不能读取 %s 详情；%s", section, info.ReadonlyReason)
	}
	raw := info.Raw
	if raw == nil {
		return base, nil
	}
	counts := map[string]int{
		"actors": lenValue(raw["actors"]), "cameras": lenValue(raw["cameras"]),
		"props": lenValue(raw["props"]), "snapshots": lenValue(raw["snapshots"]),
	}
	base["counts"] = counts
	base["limits"] = map[string]int{
		"actors": DirectorMaxActors, "cameras": DirectorMaxCameras,
		"props": DirectorMaxProps, "snapshots": DirectorMaxSnapshots,
	}
	stage := map[string]any{"duration": raw["duration"], "activeCameraId": directorString(raw["activeCameraId"])}
	base["stage"] = stage
	return base, nil
}
