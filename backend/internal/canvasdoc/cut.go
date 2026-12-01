package canvasdoc

// cutMedia 返回剪辑时间线中引用素材的宿主数据，文字片段的 host 为空。
func cutMedia(data map[string]any) []map[string]any {
	timeline, _ := data["timeline"].(map[string]any)
	tracks, _ := timeline["tracks"].([]any)
	var media []map[string]any
	for _, v := range tracks {
		track, _ := v.(map[string]any)
		clips, _ := track["clips"].([]any)
		for _, v := range clips {
			clip, _ := v.(map[string]any)
			if host, ok := clip["host"].(map[string]any); ok {
				media = append(media, host)
			}
		}
	}
	return media
}

// rewriteCutMedia 保留片段入出点与标题，只将引用换成可移植的哈希。
func (e *exporter) rewriteCutMedia(data map[string]any) {
	for _, host := range cutMedia(data) {
		if hash, ok := e.resolveValue(host["assetId"]); ok {
			host["assetHash"] = hash
		}
		delete(host, "assetId")
		delete(host, "src")
	}
}

// restoreCutMedia 根据导入账号的素材重建片段引用。
func (r *restorer) restoreCutMedia(data map[string]any) {
	for _, host := range cutMedia(data) {
		if hash, exists := host["assetHash"]; exists {
			if asset, ok := r.lookup(hash); ok {
				host["assetId"] = asset.ID
				host["src"] = asset.URL
			}
			delete(host, "assetHash")
		}
	}
}
