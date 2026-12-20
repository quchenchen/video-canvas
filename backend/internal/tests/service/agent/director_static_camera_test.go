package agent_test

import (
	"encoding/json"
	"reflect"
	"testing"

	"video-canvas/internal/canvasdoc"
)

// 早期网页保存没有动画的机位时会省略 keys。该形态应能直接继续布景，不能先清空或重建舞台。
func TestDirectorScultaStaticCameraWithoutKeys(t *testing.T) {
	const payload = `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{
  "kind":"director","label":"访谈布景","scene":{"version":1,"duration":4},
  "stage3d":{"version":2,"duration":7,"activeCameraId":"c1","scenePrompt":"保留原有桌椅",
   "actors":[{"id":"a1","label":"主持人","position":[1,0,1],"rotationY":0,"height":1.68,"figureModel":"female","posePreset":"sit","color":"#fff"}],
   "cameras":[{"id":"c1","label":"中景","position":[0,1.6,4],"target":[1,1,1],"fov":50,"aspectRatio":"16:9","lookAt":"a1"}],
   "props":[{"id":"chair","kind":"chair","label":"椅子","position":[1,0,1],"rotation":[0,0,0],"size":[0.5,1,0.5],"color":"#bbb"}],
   "thumb":{"assetId":"200","url":"/files/200.jpg"}
  }}}],"edges":[]}`
	recorder := &customScultaRecorder{enabled: true}
	b := newCustomScultaBridge(t, recorder)
	b.repo.canvas.PayloadJSON = []byte(payload)
	before := mustParseGraph(t, b.repo).Node("n_dir").Data()
	rc := platformCtx(1901104, "all")
	read := execPlatform(t.Context(), t, b, rc, "read-static", scultaGet, map[string]any{"nodeId": "n_dir"})
	var summary struct {
		DataVersion                                      string
		Editable, ScultaAvailable, ScultaCustomAvailable bool
		Cameras                                          []struct {
			ID       string
			KeyCount *int
		}
	}
	if read.IsError || json.Unmarshal([]byte(read.Content), &summary) != nil || summary.DataVersion != "v2" || !summary.Editable || !summary.ScultaAvailable || !summary.ScultaCustomAvailable {
		t.Fatalf("静态机位所在的舞台应可编辑和建模: %s", read.Content)
	}
	if len(summary.Cameras) != 1 || summary.Cameras[0].ID != "c1" || summary.Cameras[0].KeyCount == nil || *summary.Cameras[0].KeyCount != 0 {
		t.Fatalf("静态机位应报告 0 个关键帧: %s", read.Content)
	}
	if recorder.calls != 0 || len(b.repo.muts) != 0 || string(b.repo.canvas.PayloadJSON) != payload {
		t.Fatal("读取摘要不应构建或改写原文")
	}
	write := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{{"op": "add_sculta", "id": "stand", "label": "脚踏台", "design": json.RawMessage(scultaBoxDesign)}}}
	result := execPlatform(t.Context(), t, b, rc, "build-static", scultaApply, write)
	if result.IsError || recorder.calls != 1 || len(b.repo.muts) != 1 {
		t.Fatalf("应构建并提交一次，返回 %s", result.Content)
	}
	after := mustParseGraph(t, b.repo).Node("n_dir").Data()
	stage := after["stage3d"].(map[string]any)
	props := stage["props"].([]any)
	if !canvasdoc.ValidStage3D(stage) || len(props) != 2 {
		t.Fatalf("放置后舞台不合法或道具数量异常: %d", len(props))
	}
	added := props[1].(map[string]any)
	if added["id"] != "stand" || added["glbAssetId"] != scultaAsset || added["kind"] != "glb" {
		t.Fatal("未放入已构建的模型")
	}
	// 在解析得到的副本中去掉新增道具，其余字段（含人物、机位和旧 scene）应逐项不变。
	stage["props"] = props[:1]
	if !reflect.DeepEqual(after, before) {
		t.Fatal("建模意外改写了既有舞台或恢复副本")
	}
}
