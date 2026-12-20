package canvasdoc_test

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/canvasdoc"
)

// stage3dAssetPayload 是带完整 Stage3D 资产字段的 v2 导演台，并保留旧 scene 恢复副本（不应随导出/分享交付）。
const stage3dAssetPayload = `{
  "nodes": [{
    "id": "d1", "type": "canvas", "position": {"x": 0, "y": 0},
    "data": {
      "kind": "director", "label": "导演台",
      "scene": {"version": 1, "duration": 5, "activeCameraId": "c1", "characters": [], "props": [], "cameras": [],
        "thumb": {"assetId": "100", "url": "/files/u/old.png"}},
      "stage3d": {
        "version": 2, "duration": 5, "activeCameraId": "c1",
        "glbAssetId": "204", "backdropAssetId": "205",
        "actors": [],
        "cameras": [{"id": "c1", "label": "机位", "position": [0, 1, 4], "target": [0, 1, 0], "fov": 50,
          "aspectRatio": "16:9", "keys": [], "lastCaptureAssetId": "202"}],
        "props": [
          {"id": "p1", "label": "椅子", "kind": "glb", "position": [0, 0, 0], "rotation": [0, 0, 0],
            "size": [1, 1, 1], "color": "#fff", "glbAssetId": "203"},
          {"id": "p2", "label": "方块", "kind": "box", "position": [1, 0, 0], "rotation": [0, 0, 0],
            "size": [1, 1, 1], "color": "#fff"}
        ],
        "snapshots": [{"id": "s1", "cameraId": "c1", "label": "快照", "assetId": "206", "createdAt": "2026-12-18T00:00:00Z"}],
        "thumb": {"assetId": "201", "url": "/files/u/stage.png"}
      }
    }
  }],
  "edges": []
}`

func stage3dHash(char string) string { return strings.Repeat(char, 64) }

func stage3dAssetEntries() (map[string]canvasdoc.AssetEntry, map[string]string) {
	ids := map[string]string{
		"201": "a", "202": "b", "203": "c", "204": "d", "205": "e", "206": "f",
	}
	assets := map[string]canvasdoc.AssetEntry{}
	hashes := map[string]string{}
	for id, char := range ids {
		h := stage3dHash(char)
		hashes[id] = h
		kind := "image"
		if id == "203" || id == "204" {
			kind = "model3d"
		}
		assets[id] = canvasdoc.AssetEntry{Hash: h, Info: canvasdoc.AssetInfo{Kind: kind}}
	}
	return assets, hashes
}

func TestStage3DAssetRefs_Collect(t *testing.T) {
	refs, err := canvasdoc.CollectRefs([]byte(stage3dAssetPayload))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"201", "204", "205", "203", "202", "206"}
	if !reflect.DeepEqual(refs.AssetIDs, want) {
		t.Fatalf("CollectRefs = %v，期望 %v（不含 v2 恢复副本的旧 scene 缩略图）", refs.AssetIDs, want)
	}

	legacy := []byte(`{"nodes":[{"id":"d0","type":"canvas","data":{"kind":"director","scene":{"version":1,"duration":5,"activeCameraId":"c","characters":[],"props":[],"cameras":[],"thumb":{"assetId":"100","url":"/files/u/old.png"}}}}],"edges":[]}`)
	refs, err = canvasdoc.CollectRefs(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(refs.AssetIDs, []string{"100"}) {
		t.Fatalf("旧 scene 缩略图应继续被收集：%v", refs.AssetIDs)
	}
}

func TestStage3DAssetRefs_ExportAndRestore(t *testing.T) {
	assets, hashes := stage3dAssetEntries()
	doc, report, err := canvasdoc.Build(canvasdoc.ExportInput{
		Title: "带资产导演台", Payload: []byte(stage3dAssetPayload), Assets: assets,
		AppVersion: "0.9.0", Now: time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.SkippedAssets != 0 {
		t.Fatalf("SkippedAssets = %d", report.SkippedAssets)
	}
	if err := doc.Validate(canvasdoc.DefaultLimits()); err != nil {
		t.Fatalf("Validate 失败: %v", err)
	}
	if err := canvasdoc.CheckDocumentClean(doc); err != nil {
		t.Fatalf("CheckDocumentClean 失败: %v", err)
	}
	data := nodeData(t, doc, "d1")
	if _, exists := data["scene"]; exists {
		t.Error("v2 舞台的旧 scene 恢复副本不应随普通导出交付")
	}
	stage := data["stage3d"].(map[string]any)
	if stage["thumbHash"] != hashes["201"] || stage["glbAssetHash"] != hashes["204"] || stage["backdropAssetHash"] != hashes["205"] {
		t.Errorf("顶层资产哈希不对：%+v", stage)
	}
	for _, key := range []string{"thumb", "glbAssetId", "backdropAssetId"} {
		if _, exists := stage[key]; exists {
			t.Errorf("导出后不应残留 stage3d.%s", key)
		}
	}
	camera := stage["cameras"].([]any)[0].(map[string]any)
	if camera["lastCaptureAssetHash"] != hashes["202"] || camera["lastCaptureAssetId"] != nil {
		t.Errorf("机位拍摄引用不对：%+v", camera)
	}
	props := stage["props"].([]any)
	if props[0].(map[string]any)["glbAssetHash"] != hashes["203"] || props[0].(map[string]any)["glbAssetId"] != nil {
		t.Errorf("道具 GLB 引用不对：%+v", props[0])
	}
	if _, exists := props[1].(map[string]any)["glbAssetHash"]; exists {
		t.Errorf("非 GLB 道具不应产生 glbAssetHash：%+v", props[1])
	}
	snapshot := stage["snapshots"].([]any)[0].(map[string]any)
	if snapshot["assetHash"] != hashes["206"] || snapshot["assetId"] != nil {
		t.Errorf("快照引用不对：%+v", snapshot)
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	for _, banned := range []string{`/files/`, `"assetId"`, `"glbAssetId"`, `"backdropAssetId"`, `"lastCaptureAssetId"`, `"url"`, `"thumb"`} {
		if strings.Contains(string(raw), banned) {
			t.Errorf("导出文档里出现了 %s", banned)
		}
	}

	// 恢复：全部哈希换成新素材 ID / URL
	restoredAssets := map[string]canvasdoc.RestoredAsset{
		hashes["201"]: {ID: "301", URL: "/api/v1/assets/301"},
		hashes["202"]: {ID: "302", URL: "/api/v1/assets/302"},
		hashes["203"]: {ID: "303", URL: "/api/v1/assets/303"},
		hashes["204"]: {ID: "304", URL: "/api/v1/assets/304"},
		hashes["205"]: {ID: "305", URL: "/api/v1/assets/305"},
		hashes["206"]: {ID: "306", URL: "/api/v1/assets/306"},
	}
	restoredRaw, rep, err := canvasdoc.Restore(canvasdoc.RestoreInput{Doc: doc, Assets: restoredAssets})
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.MissingAssets) != 0 {
		t.Fatalf("不应有缺失素材：%+v", rep.MissingAssets)
	}
	var restored struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal(restoredRaw, &restored); err != nil {
		t.Fatal(err)
	}
	restoredData := restored.Nodes[0]["data"].(map[string]any)
	restoredStage := restoredData["stage3d"].(map[string]any)
	if restoredStage["glbAssetId"] != "304" || restoredStage["backdropAssetId"] != "305" {
		t.Errorf("顶层资产引用未还原：%+v", restoredStage)
	}
	if !reflect.DeepEqual(restoredStage["thumb"], map[string]any{"assetId": "301", "url": "/api/v1/assets/301"}) {
		t.Errorf("stage3d.thumb 未还原：%+v", restoredStage["thumb"])
	}
	rCamera := restoredStage["cameras"].([]any)[0].(map[string]any)
	if rCamera["lastCaptureAssetId"] != "302" {
		t.Errorf("机位拍摄引用未还原：%+v", rCamera)
	}
	rProps := restoredStage["props"].([]any)
	if rProps[0].(map[string]any)["glbAssetId"] != "303" {
		t.Errorf("道具 GLB 引用未还原：%+v", rProps[0])
	}
	if _, exists := rProps[1].(map[string]any)["glbAssetId"]; exists {
		t.Errorf("非 GLB 道具不应获得 glbAssetId：%+v", rProps[1])
	}
	rSnapshot := restoredStage["snapshots"].([]any)[0].(map[string]any)
	if rSnapshot["assetId"] != "306" {
		t.Errorf("快照引用未还原：%+v", rSnapshot)
	}
	for _, container := range []map[string]any{restoredStage, rCamera, rProps[0].(map[string]any), rSnapshot} {
		for key := range container {
			if strings.HasSuffix(key, "Hash") {
				t.Errorf("还原后不应残留哈希字段 %s：%+v", key, container)
			}
		}
	}
	if _, exists := restoredData["scene"]; exists {
		t.Error("恢复副本不应随导出还原回来")
	}
}

func TestStage3DAssetRefs_ExportDropsMissingRefs(t *testing.T) {
	assets, hashes := stage3dAssetEntries()
	delete(assets, "206") // 快照素材读不到
	delete(assets, "204") // 场景 GLB 读不到
	delete(assets, "203") // 道具 GLB 读不到
	delete(assets, "202") // 机位拍摄素材读不到
	doc, report, err := canvasdoc.Build(canvasdoc.ExportInput{
		Title: "缺失素材", Payload: []byte(stage3dAssetPayload), Assets: assets,
		AppVersion: "0.9.0", Now: time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.SkippedAssets != 4 {
		t.Errorf("SkippedAssets = %d，期望 4", report.SkippedAssets)
	}
	if err := doc.Validate(canvasdoc.DefaultLimits()); err != nil {
		t.Fatalf("缺失素材后文档仍应合法：%v", err)
	}
	stage := nodeData(t, doc, "d1")["stage3d"].(map[string]any)
	if _, exists := stage["glbAssetHash"]; exists {
		t.Error("读不到的场景 GLB 不应产生 glbAssetHash")
	}
	if stage["backdropAssetHash"] != hashes["205"] || stage["thumbHash"] != hashes["201"] {
		t.Errorf("可读素材哈希应保留：%+v", stage)
	}
	props := stage["props"].([]any)
	if _, exists := props[0].(map[string]any)["glbAssetHash"]; exists {
		t.Error("读不到的道具 GLB 不应产生 glbAssetHash")
	}
	camera := stage["cameras"].([]any)[0].(map[string]any)
	if _, exists := camera["lastCaptureAssetHash"]; exists {
		t.Error("读不到的机位拍摄素材不应产生 lastCaptureAssetHash")
	}
	if _, exists := stage["snapshots"]; exists {
		t.Errorf("快照素材全部读不到时应移除 snapshots：%+v", stage["snapshots"])
	}

	// 恢复时缺失的快照应被丢弃，其余字段保留
	restoredRaw, rep, err := canvasdoc.Restore(canvasdoc.RestoreInput{Doc: doc, Assets: map[string]canvasdoc.RestoredAsset{
		hashes["201"]: {ID: "401", URL: "/api/v1/assets/401"},
		hashes["205"]: {ID: "405", URL: "/api/v1/assets/405"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.MissingAssets) != 0 {
		t.Fatalf("导出文档已移除缺失项，不应再报告缺失：%+v", rep.MissingAssets)
	}
	var restored struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal(restoredRaw, &restored); err != nil {
		t.Fatal(err)
	}
	restoredStage := restored.Nodes[0]["data"].(map[string]any)["stage3d"].(map[string]any)
	if _, exists := restoredStage["glbAssetId"]; exists {
		t.Error("缺失的场景 GLB 不应被恢复")
	}
	if restoredStage["backdropAssetId"] != "405" || restoredStage["thumb"].(map[string]any)["assetId"] != "401" {
		t.Errorf("可读引用应恢复：%+v", restoredStage)
	}
	if camera := restoredStage["cameras"].([]any)[0].(map[string]any); camera["lastCaptureAssetId"] != nil {
		t.Errorf("导出时已移除的机位引用不应恢复：%+v", camera)
	}
	if _, exists := restoredStage["snapshots"]; exists {
		t.Errorf("缺失素材的快照不应恢复：%+v", restoredStage["snapshots"])
	}
}

func TestStage3DAssetRefs_RestoreDropsMissingSnapshot(t *testing.T) {
	doc := &canvasdoc.Document{
		Canvas: canvasdoc.CanvasPart{Nodes: []map[string]any{{
			"id": "d1", "type": "canvas",
			"data": map[string]any{
				"kind": "director",
				"stage3d": map[string]any{
					"version": 2, "duration": 5, "activeCameraId": "c1", "actors": []any{},
					"props": []any{
						map[string]any{"id": "p1", "glbAssetHash": stage3dHash("c")},
						map[string]any{"id": "p2", "glbAssetHash": stage3dHash("9")},
					},
					"cameras": []any{map[string]any{"id": "c1", "lastCaptureAssetHash": stage3dHash("b")}},
					"snapshots": []any{
						map[string]any{"id": "s1", "assetHash": stage3dHash("f")},
						map[string]any{"id": "s2", "assetHash": stage3dHash("8")},
					},
					"glbAssetHash":      stage3dHash("d"),
					"backdropAssetHash": stage3dHash("9"),
				},
			},
		},
		}, Edges: []map[string]any{}},
	}
	restoredRaw, rep, err := canvasdoc.Restore(canvasdoc.RestoreInput{Doc: doc, Assets: map[string]canvasdoc.RestoredAsset{
		stage3dHash("b"): {ID: "502", URL: "/api/v1/assets/502"},
		stage3dHash("c"): {ID: "503", URL: "/api/v1/assets/503"},
		stage3dHash("d"): {ID: "504", URL: "/api/v1/assets/504"},
		stage3dHash("f"): {ID: "506", URL: "/api/v1/assets/506"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.MissingAssets) == 0 {
		t.Error("缺失的哈希应记入 MissingAssets")
	}
	var restored struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal(restoredRaw, &restored); err != nil {
		t.Fatal(err)
	}
	stage := restored.Nodes[0]["data"].(map[string]any)["stage3d"].(map[string]any)
	if stage["glbAssetId"] != "504" {
		t.Errorf("glbAssetId 未恢复：%+v", stage)
	}
	if _, exists := stage["backdropAssetId"]; exists {
		t.Error("缺失的 backdropAssetHash 不应产生 backdropAssetId")
	}
	props := stage["props"].([]any)
	if props[0].(map[string]any)["glbAssetId"] != "503" {
		t.Errorf("道具 GLB 未恢复：%+v", props[0])
	}
	if _, exists := props[1].(map[string]any)["glbAssetId"]; exists {
		t.Error("缺失的道具 GLB 不应产生 glbAssetId")
	}
	snapshots := stage["snapshots"].([]any)
	if len(snapshots) != 1 || snapshots[0].(map[string]any)["id"] != "s1" || snapshots[0].(map[string]any)["assetId"] != "506" {
		t.Errorf("缺失素材的快照应被丢弃：%+v", snapshots)
	}
}

func TestStage3DAssetRefs_ValidateAndReferencedSets(t *testing.T) {
	hashes := map[string]string{
		"glb": stage3dHash("a"), "backdrop": stage3dHash("b"), "prop": stage3dHash("c"),
		"camera": stage3dHash("d"), "snapshot": stage3dHash("e"), "thumb": stage3dHash("f"),
	}
	doc := &canvasdoc.Document{
		Format: canvasdoc.Format, Version: canvasdoc.CurrentVersion,
		Assets: map[string]canvasdoc.AssetInfo{},
		Canvas: canvasdoc.CanvasPart{Nodes: []map[string]any{{
			"id": "d1", "type": "canvas",
			"data": map[string]any{"kind": "director", "stage3d": map[string]any{
				"version": 2, "glbAssetHash": hashes["glb"], "backdropAssetHash": hashes["backdrop"],
				"thumbHash": hashes["thumb"],
				"props":     []any{map[string]any{"glbAssetHash": hashes["prop"]}},
				"cameras":   []any{map[string]any{"lastCaptureAssetHash": hashes["camera"]}},
				"snapshots": []any{map[string]any{"assetHash": hashes["snapshot"]}},
			}},
		}}, Edges: []map[string]any{}},
	}
	for _, h := range hashes {
		doc.Assets[h] = canvasdoc.AssetInfo{Kind: "image"}
	}
	if err := doc.Validate(canvasdoc.DefaultLimits()); err != nil {
		t.Fatalf("完整引用应通过 Validate：%v", err)
	}
	referenced := canvasdoc.ReferencedSets(doc)
	if len(referenced) != len(hashes) {
		t.Errorf("ReferencedSets 应包含全部 6 个 Stage3D 哈希，实际 %d：%v", len(referenced), referenced)
	}
	for name, h := range hashes {
		delete(doc.Assets, h)
		if err := doc.Validate(canvasdoc.DefaultLimits()); err == nil {
			t.Errorf("缺少 %s 引用素材时 Validate 应失败", name)
		}
		doc.Assets[h] = canvasdoc.AssetInfo{Kind: "image"}
	}
}

func TestStage3DAssetRefs_ProjectShared(t *testing.T) {
	projected, err := canvasdoc.ProjectShared([]byte(stage3dAssetPayload), func(id string) string {
		return "/api/v1/canvas-media/C/" + id
	})
	if err != nil {
		t.Fatalf("ProjectShared 失败：%v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(projected, &payload); err != nil {
		t.Fatal(err)
	}
	node := payload["nodes"].([]any)[0].(map[string]any)
	data := node["data"].(map[string]any)
	if _, exists := data["scene"]; exists {
		t.Error("共享投影不应包含旧 scene 恢复副本")
	}
	stage := data["stage3d"].(map[string]any)
	if stage["glbAssetId"] != "204" || stage["backdropAssetId"] != "205" {
		t.Errorf("共享投影应保留并校验 Stage3D 资产 ID：%+v", stage)
	}
	if !reflect.DeepEqual(stage["thumb"], map[string]any{"assetId": "201", "url": "/api/v1/canvas-media/C/201"}) {
		t.Errorf("缩略图 URL 应替换为素材授权地址：%+v", stage["thumb"])
	}
	props := stage["props"].([]any)
	if props[0].(map[string]any)["glbAssetId"] != "203" {
		t.Errorf("道具 GLB 资产 ID 应保留：%+v", props[0])
	}
	if camera := stage["cameras"].([]any)[0].(map[string]any); camera["lastCaptureAssetId"] != "202" {
		t.Errorf("机位拍摄素材 ID 应保留：%+v", camera)
	}
	if snapshot := stage["snapshots"].([]any)[0].(map[string]any); snapshot["assetId"] != "206" {
		t.Errorf("快照资产 ID 应保留：%+v", snapshot)
	}
	if bytes.Contains(projected, []byte("/files/")) {
		t.Errorf("共享投影不应残留 /files/ 路径：%s", projected)
	}
	if _, err := canvasdoc.ProjectCollaboration([]byte(stage3dAssetPayload), func(id string) string {
		return "/api/v1/canvas-media/C/" + id
	}); err != nil {
		t.Fatalf("ProjectCollaboration 失败：%v", err)
	}

	// 非法的 Stage3D 资产 ID 不能进入共享投影
	for _, invalid := range []string{
		`{"glbAssetId":"abc"}`,
		`{"glbAssetId":"0"}`,
		`{"backdropAssetId":"01"}`,
		`{"props":[{"glbAssetId":"-1"}]}`,
		`{"cameras":[{"lastCaptureAssetId":"x"}]}`,
		`{"snapshots":[{"assetId":""}]}`,
	} {
		raw := `{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","stage3d":` +
			mergeStage3DInvalid(invalid) + `}}],"edges":[]}`
		if _, err := canvasdoc.ProjectShared([]byte(raw), func(id string) string { return "/m/" + id }); err == nil {
			t.Errorf("非法 Stage3D 资产字段应被共享投影拒绝：%s", invalid)
		}
	}
}

func mergeStage3DInvalid(fragment string) string {
	return `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],` + strings.TrimPrefix(fragment, "{")
}

func TestStage3DAssetRefs_AttachSharedURLs(t *testing.T) {
	var payload map[string]any
	if err := json.Unmarshal([]byte(stage3dAssetPayload), &payload); err != nil {
		t.Fatal(err)
	}
	payload["viewport"] = map[string]any{"x": 12, "y": 24, "zoom": 0.5}
	nodes := payload["nodes"].([]any)
	nodes = append(nodes, map[string]any{
		"id": "image", "type": "canvas", "position": map[string]any{"x": 100, "y": 0},
		"data": map[string]any{"kind": "image", "label": "图片", "assetId": "300"},
	})
	payload["nodes"] = nodes
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	attached, err := canvasdoc.AttachStage3DAssetURLs(raw, map[string]string{
		"201": "/api/v1/canvas-media/C/201",
		"202": "/api/v1/canvas-media/C/202",
		"203": "/api/v1/canvas-media/C/203",
		"204": "/api/v1/canvas-media/C/204",
		"205": "/api/v1/canvas-media/C/205",
		"300": "/api/v1/canvas-media/C/300",
	})
	if err != nil {
		t.Fatalf("AttachStage3DAssetURLs 失败：%v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(attached, &out); err != nil {
		t.Fatal(err)
	}
	if viewport, _ := out["viewport"].(map[string]any); viewport["x"] != float64(12) || viewport["zoom"] != 0.5 {
		t.Fatalf("应保留 viewport: %+v", out["viewport"])
	}
	outNodes := out["nodes"].([]any)
	directorData := outNodes[0].(map[string]any)["data"].(map[string]any)
	got, ok := directorData["stage3dAssetUrls"].(map[string]any)
	if !ok {
		t.Fatalf("导演台节点缺少 Stage3D 素材地址表：%+v", directorData)
	}
	want := map[string]any{
		"202": "/api/v1/canvas-media/C/202",
		"203": "/api/v1/canvas-media/C/203",
		"204": "/api/v1/canvas-media/C/204",
		"205": "/api/v1/canvas-media/C/205",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Stage3D 素材地址表不对：%+v，期望 %+v", got, want)
	}
	imageData := outNodes[1].(map[string]any)["data"].(map[string]any)
	if _, exists := imageData["stage3dAssetUrls"]; exists {
		t.Fatalf("非导演台节点不应获得 Stage3D 素材地址表：%+v", imageData)
	}
}
