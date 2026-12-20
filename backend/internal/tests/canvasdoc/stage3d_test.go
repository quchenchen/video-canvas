package canvasdoc_test

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/canvasdoc"
)

const (
	stageSceneA = `{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
	stageSceneB = `{"version":1,"duration":9,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
)

func directorPayload(position string, dataFields string) []byte {
	return []byte(`{"nodes":[{"id":"d1","type":"canvas","position":` + position + `,"data":{"kind":"director","label":"导演台",` + dataFields + `}}],"edges":[]}`)
}

func TestCheckStage3DUpdate(t *testing.T) {
	sceneField := `"scene":` + stageSceneA
	v1Stage := `"stage3d":{"version":1,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[]}`
	v2Stage := `"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[]}`
	v2StageEdited := `"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[],"presetId":"p2"}`
	v3Stage := `"stage3d":{"version":3,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[]}`

	none := directorPayload(`{"x":0,"y":0}`, sceneField)
	noneSceneChanged := directorPayload(`{"x":0,"y":0}`, `"scene":`+stageSceneB)
	v1 := directorPayload(`{"x":0,"y":0}`, sceneField+","+v1Stage)
	v2 := directorPayload(`{"x":0,"y":0}`, sceneField+","+v2Stage)
	v2Moved := directorPayload(`{"x":30,"y":50}`, sceneField+","+v2Stage)
	v2Edited := directorPayload(`{"x":0,"y":0}`, sceneField+","+v2StageEdited)
	v2SceneChanged := directorPayload(`{"x":0,"y":0}`, `"scene":`+stageSceneB+","+v2Stage)
	v2SceneMissing := directorPayload(`{"x":0,"y":0}`, v2Stage)
	v2Downgraded := directorPayload(`{"x":0,"y":0}`, sceneField+","+v1Stage)
	v3 := directorPayload(`{"x":0,"y":0}`, sceneField+","+v3Stage)
	v3Edited := directorPayload(`{"x":0,"y":0}`, sceneField+`,`+`"stage3d":{"version":3,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[],"presetId":"p3"}`)
	deleted := []byte(`{"nodes":[],"edges":[]}`)
	kindChanged := []byte(`{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"image","label":"不是导演台","scene":` + stageSceneA + `,"stage3d":{"version":2}}}],"edges":[]}`)
	newNode := []byte(`{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台",` + sceneField + `,` + v2Stage + `}},{"id":"new","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"新节点",` + sceneField + `,` + v2Stage + `}}],"edges":[]}`)

	tests := []struct {
		name      string
		current   []byte
		next      []byte
		protected bool
	}{
		{name: "旧节点没有 stage3d 时允许普通编辑", current: none, next: noneSceneChanged},
		{name: "旧节点首次添加 v2 且保留 scene 允许", current: none, next: v2},
		{name: "v1 首次升级 v2 且保留旧 scene 允许", current: v1, next: v2},
		{name: "旧 payload 去掉 v1 舞台被拒绝", current: v1, next: none, protected: true},
		{name: "v2 节点移动位置允许", current: v2, next: v2Moved},
		{name: "v2 节点编辑舞台自身允许", current: v2, next: v2Edited},
		{name: "v2 被降级到 v1 被拒绝", current: v2, next: v2Downgraded, protected: true},
		{name: "旧 payload 去掉 v2 舞台被拒绝", current: v2, next: none, protected: true},
		{name: "v2 改写旧 scene 恢复副本被拒绝", current: v2, next: v2SceneChanged, protected: true},
		{name: "v2 删除旧 scene 恢复副本被拒绝", current: v2, next: v2SceneMissing, protected: true},
		{name: "v2 删除节点允许", current: v2, next: deleted},
		{name: "v2 节点种类被改掉被拒绝", current: v2, next: kindChanged, protected: true},
		{name: "未知版本原样未改允许", current: v3, next: v3},
		{name: "未知版本被修改被拒绝", current: v3, next: v3Edited, protected: true},
		{name: "新增导演台节点允许", current: none, next: newNode},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := canvasdoc.CheckStage3DUpdate(tt.current, tt.next)
			if tt.protected {
				if !errors.Is(err, canvasdoc.ErrStage3DProtected) {
					t.Fatalf("应返回 ErrStage3DProtected，得到 %v", err)
				}
			} else if err != nil {
				t.Fatalf("不应拒绝：%v", err)
			}
		})
	}
}

func TestCheckStage3DFieldUpdate(t *testing.T) {
	raw := func(s string) json.RawMessage { return json.RawMessage(s) }
	base := map[string]json.RawMessage{
		"kind":    raw(`"director"`),
		"scene":   raw(stageSceneA),
		"stage3d": raw(`{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[]}`),
	}
	edited := map[string]json.RawMessage{
		"kind":    raw(`"director"`),
		"scene":   raw(stageSceneA),
		"stage3d": raw(`{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[],"presetId":"p2"}`),
	}
	sceneChanged := map[string]json.RawMessage{
		"kind":    raw(`"director"`),
		"scene":   raw(stageSceneB),
		"stage3d": base["stage3d"],
	}
	legacyWrite := map[string]json.RawMessage{
		"kind":  raw(`"director"`),
		"scene": raw(stageSceneB),
	}
	if err := canvasdoc.CheckStage3DFieldUpdate(base, edited); err != nil {
		t.Fatalf("v2 字段编辑不应拒绝：%v", err)
	}
	for name, next := range map[string]map[string]json.RawMessage{"改 scene": sceneChanged, "旧写去掉 stage3d": legacyWrite} {
		t.Run(name, func(t *testing.T) {
			if err := canvasdoc.CheckStage3DFieldUpdate(base, next); !errors.Is(err, canvasdoc.ErrStage3DProtected) {
				t.Fatalf("应返回 ErrStage3DProtected，得到 %v", err)
			}
		})
	}
}

func TestProjectSharedV2StripsRecoveryScene(t *testing.T) {
	raw := []byte(`{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[],"thumb":{"assetId":"22","url":"/files/u/old.png"}},"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}],"props":[],"thumb":{"assetId":"33","url":"/files/u/new.png"}}}}],"edges":[]}`)
	for name, project := range map[string]func([]byte, func(string) string) ([]byte, error){
		"shared":        canvasdoc.ProjectShared,
		"collaboration": canvasdoc.ProjectCollaboration,
	} {
		t.Run(name, func(t *testing.T) {
			got, err := project(raw, func(id string) string { return "/reader/" + id })
			if err != nil {
				t.Fatal(err)
			}
			var payload struct {
				Nodes []struct {
					Data map[string]any `json:"data"`
				} `json:"nodes"`
			}
			if err := json.Unmarshal(got, &payload); err != nil {
				t.Fatal(err)
			}
			data := payload.Nodes[0].Data
			if _, exists := data["scene"]; exists {
				t.Errorf("v2 共享投影不应包含旧 scene 恢复副本: %s", got)
			}
			if _, exists := data["stage3d"]; !exists {
				t.Errorf("v2 共享投影缺少 stage3d: %s", got)
			}
			out := string(got)
			for _, banned := range []string{`/files/`, `"22"`} {
				if strings.Contains(out, banned) {
					t.Errorf("共享投影泄漏了原环境素材信息 %s: %s", banned, out)
				}
			}
			for _, want := range []string{`/reader/33`} {
				if !strings.Contains(out, want) {
					t.Errorf("共享投影缺少重写地址 %s: %s", want, out)
				}
			}
		})
	}
}

func TestBuildStage3DV2StripsRecoverySceneAndOldThumbRef(t *testing.T) {
	h1 := strings.Repeat("a", 64)
	h2 := strings.Repeat("b", 64)
	payload := []byte(`{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[],"thumb":{"assetId":"9001","url":"/files/u/thumb.png"}},"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}],"props":[],"thumb":{"assetId":"9002","url":"/files/u/stage.png"}}}}],"edges":[]}`)
	refs, err := canvasdoc.CollectRefs(payload)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(refs.AssetIDs, []string{"9002"}) {
		t.Fatalf("CollectRefs 只应收集当前 v2 缩略图，得到 %v", refs.AssetIDs)
	}
	assets := map[string]canvasdoc.AssetEntry{
		"9001": {Hash: h1, Info: canvasdoc.AssetInfo{Kind: "image"}},
		"9002": {Hash: h2, Info: canvasdoc.AssetInfo{Kind: "image"}},
	}
	doc, report, err := canvasdoc.Build(canvasdoc.ExportInput{
		Title:      "导演台",
		Payload:    payload,
		Assets:     assets,
		AppVersion: "0.9.0",
		Now:        time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("Build 返回错误: %v", err)
	}
	if report.SkippedAssets != 0 {
		t.Fatalf("SkippedAssets = %d", report.SkippedAssets)
	}
	data := nodeData(t, doc, "d1")
	if _, exists := data["scene"]; exists {
		t.Fatalf("导出的 v2 节点不应包含旧 scene 恢复副本")
	}
	stage := data["stage3d"].(map[string]any)
	if stage["thumbHash"] != h2 {
		t.Fatalf("stage3d.thumbHash = %v，期望 %s", stage["thumbHash"], h2)
	}
	raw, _ := json.Marshal(doc)
	if strings.Contains(string(raw), h1) {
		t.Fatalf("旧 scene 的缩略图素材不应进入导出文档")
	}
	if _, exists := doc.Assets[h1]; exists {
		t.Fatalf("旧 scene 的缩略图素材不应登记为导出素材")
	}
}

func TestValidStage3DAcceptsThumbWithAssetAndURL(t *testing.T) {
	decode := func(raw string) map[string]any {
		var out map[string]any
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	base := `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}],"props":[]`
	if !canvasdoc.ValidStage3D(decode(base + `,"thumb":{"assetId":"42","url":"/files/42/thumb.png"}}`)) {
		t.Fatal("带 assetId 与 url 的缩略图应通过 Stage3D 校验")
	}
	if canvasdoc.ValidStage3D(decode(base + `,"thumb":{"assetId":"42","url":""}}`)) {
		t.Fatal("空 url 缩略图应拒绝")
	}
	if canvasdoc.ValidStage3D(decode(base + `,"thumb":{"assetId":"42","url":"https://example.com/a.jpg"}}`)) {
		t.Fatal("外部地址缩略图应拒绝")
	}
	if canvasdoc.ValidStage3D(decode(base + `,"thumb":{"assetId":"42","url":"/files/42.png","extra":1}}`)) {
		t.Fatal("未知缩略图字段应拒绝")
	}
}
