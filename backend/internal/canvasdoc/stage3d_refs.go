package canvasdoc

// stage3DObjects 取出 stage3d 里的对象数组（props / cameras / snapshots），类型不对的项与值跳过。
func stage3DObjects(value any) []map[string]any {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	out := make([]map[string]any, 0, len(list))
	for _, item := range list {
		if m, ok := item.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

// stage3DAssetIDs 收集 v2 舞台里除 thumb 外的全部素材 ID（原环境形态，用于导出替换为哈希/导入前收集）：
// glbAssetId、backdropAssetId、props[].glbAssetId、cameras[].lastCaptureAssetId、snapshots[].assetId。
func stage3DAssetIDs(container map[string]any) []string {
	if container == nil {
		return nil
	}
	var ids []string
	ids = appendAssetID(ids, container["glbAssetId"])
	ids = appendAssetID(ids, container["backdropAssetId"])
	for _, item := range stage3DObjects(container["props"]) {
		ids = appendAssetID(ids, item["glbAssetId"])
	}
	for _, item := range stage3DObjects(container["cameras"]) {
		ids = appendAssetID(ids, item["lastCaptureAssetId"])
	}
	for _, item := range stage3DObjects(container["snapshots"]) {
		ids = appendAssetID(ids, item["assetId"])
	}
	return ids
}

// stage3DHashRefs 收集 v2 舞台里除 thumbHash 外的全部素材哈希（导出文件形态，用于 Validate 与导入复制）：
// glbAssetHash、backdropAssetHash、props[].glbAssetHash、cameras[].lastCaptureAssetHash、snapshots[].assetHash。
func stage3DHashRefs(container map[string]any) []string {
	if container == nil {
		return nil
	}
	var refs []string
	refs = appendString(refs, container["glbAssetHash"])
	refs = appendString(refs, container["backdropAssetHash"])
	for _, item := range stage3DObjects(container["props"]) {
		refs = appendString(refs, item["glbAssetHash"])
	}
	for _, item := range stage3DObjects(container["cameras"]) {
		refs = appendString(refs, item["lastCaptureAssetHash"])
	}
	for _, item := range stage3DObjects(container["snapshots"]) {
		refs = appendString(refs, item["assetHash"])
	}
	return refs
}
