package canvasgraph_test

import (
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/canvasdoc"
)

const directorV2BaseState = `{"version":2,"duration":5,"activeCameraId":"c1","actors":[` +
	`{"id":"a1","label":"角色","color":"#d4d4d8","position":[0,0,0],"rotationY":0,"height":1.78,"uniformScale":1,"posePreset":"stand","figureModel":"male"}],` +
	`"cameras":[` +
	`{"id":"c1","label":"机位1","position":[0,1.6,4],"target":[0,1.3,0],"fov":50,"aspectRatio":"16:9","keys":[],"lookAt":"a1"},` +
	`{"id":"c2","label":"机位2","position":[3,1.6,3],"target":[0,1.3,0],"fov":50,"aspectRatio":"16:9","keys":[]}],` +
	`"props":[` +
	`{"id":"p1","label":"椅子","kind":"chair","position":[1,0,1],"rotation":[0,0,0],"size":[1,1,1],"color":"#94a3b8"}]}`

func directorV2Payload(t *testing.T, state string) string {
	t.Helper()
	return `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":{"version":1,"duration":5,"activeCameraId":"c1","characters":[],"cameras":[],"props":[]},"stage3d":` + state + `}}],"edges":[]}`
}

const directorLegacyPayload = `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"旧导演台","scene":{"version":1,"duration":5,"activeCameraId":"c2","characters":[{"id":"a1","name":"主角","color":"#ffffff","model":"female","pose":"talk","scale":1.1,"x":1,"z":2,"yaw":90,"hidden":true,"keys":[{"t":2,"x":1,"z":2,"yaw":30,"ease":"linear"},{"t":1,"x":0,"z":0,"yaw":0}]}],"props":[{"id":"p1","name":"桌子","shape":"table","x":1,"z":1,"yaw":45,"w":2,"h":1,"d":1,"locked":true}],"cameras":[{"id":"c1","name":"正面","aspect":"16:9","x":0,"y":1.6,"z":4,"yaw":0,"pitch":0,"fov":50,"lookAt":"a1","keys":[]},{"id":"c2","name":"侧面","aspect":"4:3","x":3,"y":1.6,"z":3,"yaw":-30,"pitch":-10,"fov":40,"keys":[]}],"thumb":{"assetId":"123","url":"/files/123.png"}}}}],"edges":[]}`

func mustDirectorOps(t *testing.T, raw string) []canvasgraph.DirectorOp {
	t.Helper()
	ops, err := canvasgraph.ParseDirectorOps([]byte(raw))
	if err != nil {
		t.Fatalf("ParseDirectorOps: %v", err)
	}
	return ops
}

func TestParseDirectorOps(t *testing.T) {
	ops := mustDirectorOps(t, `[{"op":"set_stage","duration":6,"lightingPreset":"cyber"},{"op":"add_actor","label":"甲","keys":[{"t":2,"x":0,"z":0,"yaw":0},{"t":1,"x":1,"z":1,"yaw":90,"ease":"linear"}]},{"op":"remove_prop","id":"p1"}]`)
	if len(ops) != 3 {
		t.Fatalf("应解析 3 项，得到 %d", len(ops))
	}
	for _, invalid := range []struct{ name, raw, want string }{
		{"空数组", `[]`, "不能为空"},
		{"未知 op", `[{"op":"explode"}]`, "不认识的 op"},
		{"未知字段", `[{"op":"set_stage","duration":5,"extra":1}]`, "extra"},
		{"超过 30 项", `[` + strings.TrimSuffix(strings.Repeat(`{"op":"set_stage"},`, 31), ",") + `]`, "最多 30 项"},
		{"空内容", ``, "缺少 ops"},
		{"非数组", `{"op":"set_stage"}`, "必须是操作数组"},
	} {
		t.Run(invalid.name, func(t *testing.T) {
			_, err := canvasgraph.ParseDirectorOps([]byte(invalid.raw))
			if err == nil || !strings.Contains(err.Error(), invalid.want) {
				t.Fatalf("应报含 %q 的错误，得到 %v", invalid.want, err)
			}
		})
	}
}

func TestInspectDirectorAndView(t *testing.T) {
	g := mustParse(t, directorLegacyPayload)
	info, _, err := canvasgraph.InspectDirector(g, "n_dir")
	if err != nil {
		t.Fatal(err)
	}
	if info.DataVersion != canvasgraph.DirectorVersionLegacy || !info.Editable || !info.MigratesOnEdit || info.State == nil {
		t.Fatalf("旧档应给出可编辑迁移视图: %+v", info)
	}
	if !canvasdoc.ValidStage3D(info.State) {
		t.Fatal("旧档迁移视图应通过 v2 校验")
	}
	summary, err := canvasgraph.DirectorView(info, "summary")
	if err != nil {
		t.Fatal(err)
	}
	if summary["dataVersion"] != canvasgraph.DirectorVersionLegacy || summary["migratesOnEdit"] != true {
		t.Fatalf("摘要缺少迁移元信息: %v", summary)
	}
	for _, section := range []string{"summary", "actors", "cameras", "props", "stage"} {
		view, err := canvasgraph.DirectorView(info, section)
		if err != nil {
			t.Fatalf("section %s: %v", section, err)
		}
		encoded, _ := json.Marshal(view)
		for _, secret := range []string{"assetId", "/files/123", `"123"`} {
			if strings.Contains(string(encoded), secret) {
				t.Errorf("section %s 不应暴露素材引用 %s: %s", section, secret, encoded)
			}
		}
	}
	if _, err := canvasgraph.DirectorView(info, "unknown"); err == nil {
		t.Fatal("未知 section 应拒绝")
	}

	for _, tc := range []struct {
		name, stage, wantVersion string
		editable                 bool
	}{
		{"v1 只读", `{"version":1,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, canvasgraph.DirectorVersionV1, false},
		{"未知版本只读", `{"version":3,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, canvasgraph.DirectorVersionUnsupported, false},
		{"损坏 v2 只读", `{"version":2,"duration":5,"activeCameraId":"missing","actors":[],"cameras":[],"props":[]}`, canvasgraph.DirectorVersionUnsupported, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			nodeGraph := mustParse(t, `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","stage3d":`+tc.stage+`}}],"edges":[]}`)
			got, _, err := canvasgraph.InspectDirector(nodeGraph, "n_dir")
			if err != nil {
				t.Fatal(err)
			}
			if got.DataVersion != tc.wantVersion || got.Editable != tc.editable || got.State != nil {
				t.Fatalf("状态不对: %+v", got)
			}
			if _, err := canvasgraph.DirectorView(got, "summary"); err != nil {
				t.Fatalf("只读档仍应返回摘要: %v", err)
			}
			if _, err := canvasgraph.DirectorView(got, "actors"); err == nil {
				t.Fatal("只读档不能读取可编辑分区")
			}
		})
	}
}

func TestDirectorDetailHidesRawStage(t *testing.T) {
	g := mustParse(t, directorLegacyPayload)
	d, err := canvasgraph.Detail(g, []string{"n_dir"})
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Nodes) != 1 {
		t.Fatalf("应返回 1 个节点: %+v", d)
	}
	encoded, _ := json.Marshal(d.Nodes[0].Data)
	if strings.Contains(string(encoded), "scene") || strings.Contains(string(encoded), "/files/123") || strings.Contains(string(encoded), "assetId") {
		t.Fatalf("canvas_get_state 的导演台详情不应带整份舞台或素材地址: %s", encoded)
	}
	if !strings.Contains(string(encoded), "director") || !strings.Contains(string(encoded), "legacy") {
		t.Fatalf("应返回导演台摘要: %s", encoded)
	}
}

func TestApplyDirector_LegacyMigratesOnlyOnEffectiveEdit(t *testing.T) {
	g := mustParse(t, directorLegacyPayload)
	originalScene, _ := json.Marshal(node(t, g, "n_dir").Data()["scene"])

	res, err := canvasgraph.ApplyDirector(g, "n_dir", mustDirectorOps(t, `[{"op":"set_stage","activeCameraId":"c1"}]`), opts())
	if err != nil {
		t.Fatal(err)
	}
	if !res.NoEffectiveChange || res.Migrated || len(res.Changes) != 0 || res.DataVersion != canvasgraph.DirectorVersionLegacy {
		t.Fatalf("只改当前机位不算有效修改: %+v", res)
	}
	if _, exists := node(t, res.Graph, "n_dir").Data()["stage3d"]; exists {
		t.Fatal("只改当前机位不应迁移写 stage3d")
	}
	if len(res.Warnings) == 0 {
		t.Fatal("应提醒旧场景未迁移")
	}

	res, err = canvasgraph.ApplyDirector(g, "n_dir", mustDirectorOps(t, `[{"op":"update_actor","id":"a1","label":"新名字"}]`), opts())
	if err != nil {
		t.Fatal(err)
	}
	if !res.Migrated || res.DataVersion != canvasgraph.DirectorVersionV2 || len(res.Changes) == 0 {
		t.Fatalf("首次有效修改应迁移: %+v", res)
	}
	data := node(t, res.Graph, "n_dir").Data()
	stage, ok := data["stage3d"].(map[string]any)
	if !ok || !canvasdoc.ValidStage3D(stage) {
		t.Fatalf("写回的 stage3d 应合法: %+v", data["stage3d"])
	}
	sceneNow, _ := json.Marshal(data["scene"])
	if string(sceneNow) != string(originalScene) {
		t.Fatal("迁移不能改写旧 scene 恢复副本")
	}
	if _, exists := node(t, g, "n_dir").Data()["stage3d"]; exists {
		t.Fatal("ApplyDirector 不能修改入参图")
	}
}

func TestRevertDirectorMigrationKeepsStage3D(t *testing.T) {
	g := mustParse(t, directorLegacyPayload)
	res, err := canvasgraph.ApplyDirector(g, "n_dir", mustDirectorOps(t, `[{"op":"update_actor","id":"a1","label":"新名字"}]`), opts())
	if err != nil {
		t.Fatal(err)
	}
	reverted := canvasgraph.Revert(res.Graph, res.Changes)
	if reverted.Reverted == 0 {
		t.Fatal("应撤销内容编辑")
	}
	data := node(t, reverted.Graph, "n_dir").Data()
	stage, ok := data["stage3d"].(map[string]any)
	if !ok || !canvasdoc.ValidStage3D(stage) {
		t.Fatalf("撤销首次迁移编辑后仍应保留合法 v2 舞台: %+v", data["stage3d"])
	}
	actors := stage["actors"].([]any)
	if len(actors) != 1 || directorField(actors[0], "label") != "主角" {
		t.Fatalf("内容编辑应回退到旧 scene 的迁移基线: %+v", actors)
	}

	// 已升级 v2 的后续编辑撤销回到修改前的 v2 舞台。
	v2 := mustParse(t, directorV2Payload(t, directorV2BaseState))
	edit, err := canvasgraph.ApplyDirector(v2, "n_dir", mustDirectorOps(t, `[{"op":"update_actor","id":"a1","label":"改过"}]`), opts())
	if err != nil {
		t.Fatal(err)
	}
	back := canvasgraph.Revert(edit.Graph, edit.Changes)
	state := node(t, back.Graph, "n_dir").Data()["stage3d"].(map[string]any)
	if directorField(state["actors"].([]any)[0], "label") != "角色" {
		t.Fatalf("v2 编辑撤销应恢复原标题: %+v", state["actors"])
	}
}

func TestApplyDirector_CreateAndEdit(t *testing.T) {
	ops := mustDirectorOps(t, `[{"op":"create","label":"新导演台","position":{"x":120,"y":80}},{"op":"add_actor","label":"配角"},{"op":"add_prop","kind":"desk","label":"书桌","position":[0,0,2]}]`)
	created, err := canvasgraph.ApplyDirector(mustParse(t, `{}`), "", ops, opts())
	if err != nil {
		t.Fatal(err)
	}
	if !created.Created || created.NodeID == "" || len(created.Changes) == 0 {
		t.Fatalf("应新建导演台: %+v", created)
	}
	nodeData := node(t, created.Graph, created.NodeID).Data()
	if nodeData["kind"] != canvasgraph.KindDirector || nodeData["label"] != "新导演台" {
		t.Fatalf("节点数据不对: %+v", nodeData)
	}
	if !canvasdoc.ValidStage3D(nodeData["stage3d"]) {
		t.Fatalf("新建舞台不合法: %+v", nodeData["stage3d"])
	}
	if _, ok := nodeData["scene"].(map[string]any); !ok {
		t.Fatal("新建导演台应保留默认 scene 恢复副本")
	}

	if _, err := canvasgraph.ApplyDirector(mustParse(t, `{}`), "", mustDirectorOps(t, `[{"op":"set_stage","duration":6}]`), opts()); err == nil {
		t.Fatal("修改已有导演台缺少 nodeId 应拒绝")
	}
	if _, err := canvasgraph.ApplyDirector(mustParse(t, `{}`), "n_dir", mustDirectorOps(t, `[{"op":"create","position":{"x":0,"y":0}}]`), opts()); err == nil {
		t.Fatal("create 传 nodeId 应拒绝")
	}
	if _, err := canvasgraph.ApplyDirector(mustParse(t, `{}`), "", mustDirectorOps(t, `[{"op":"set_stage"},{"op":"create","position":{"x":0,"y":0}}]`), opts()); err == nil {
		t.Fatal("create 不是第一项应拒绝")
	}
}

func TestApplyDirector_V2SemanticsAndCleanup(t *testing.T) {
	g := mustParse(t, directorV2Payload(t, directorV2BaseState))
	ops := mustDirectorOps(t, `[
		{"op":"set_stage","duration":6.5,"lightingPreset":"golden","startCameraId":"c1","endCameraId":"c2","cameraMoveEasing":"linear","showGrid":true},
		{"op":"add_actor","id":"a2","label":"配角","figureModel":"female","posePreset":"walk","rotationY":0.5},
		{"op":"add_camera","id":"c3","label":"特写","position":[1,1.5,2],"target":[0,1.2,0],"fov":35,"lookAt":"a2","focalLengthMm":50,"shotPreset":"closeup"},
		{"op":"update_prop","id":"p1","size":[2,1,1.5],"color":"#ff0000"},
		{"op":"remove_camera","id":"c2"}
	]`)
	res, err := canvasgraph.ApplyDirector(g, "n_dir", ops, opts())
	if err != nil {
		t.Fatal(err)
	}
	state, _ := node(t, res.Graph, "n_dir").Data()["stage3d"].(map[string]any)
	if !canvasdoc.ValidStage3D(state) {
		t.Fatalf("修改后的舞台不合法: %+v", state)
	}
	if state["duration"] != 6.5 || state["lightingPreset"] != "golden" || state["showGrid"] != true {
		t.Fatalf("set_stage 未生效: %+v", state)
	}
	if state["startCameraId"] != "c1" || state["endCameraId"] != nil || state["cameraMoveEasing"] != "linear" {
		t.Fatalf("删除停机位应清理 endCameraId 并保留有效引用: %+v", state)
	}
	actors := state["actors"].([]any)
	if len(actors) != 2 || directorField(actors[1], "id") != "a2" || directorField(actors[1], "figureModel") != "female" {
		t.Fatalf("人物新增不对: %+v", actors)
	}
	cameras := state["cameras"].([]any)
	if len(cameras) != 2 {
		t.Fatalf("机位数应为 2: %+v", cameras)
	}
	prop := state["props"].([]any)[0].(map[string]any)
	if prop["color"] != "#ff0000" {
		t.Fatalf("道具更新不对: %+v", prop)
	}
	foundWarning := false
	for _, w := range res.Warnings {
		if strings.Contains(w, "删除机位") {
			foundWarning = true
		}
	}
	if !foundWarning {
		t.Fatalf("删除机位应有提醒: %v", res.Warnings)
	}

	// 删除被 lookAt 引用的人物会清掉机位引用并提醒。
	res, err = canvasgraph.ApplyDirector(res.Graph, "n_dir", mustDirectorOps(t, `[{"op":"remove_actor","id":"a2"}]`), opts())
	if err != nil {
		t.Fatal(err)
	}
	state, _ = node(t, res.Graph, "n_dir").Data()["stage3d"].(map[string]any)
	for _, cam := range state["cameras"].([]any) {
		row, _ := cam.(map[string]any)
		if row["id"] == "c3" && row["lookAt"] != nil {
			t.Fatalf("删除人物应清掉机位 lookAt: %+v", cam)
		}
		if row["id"] == "c1" && row["lookAt"] != "a1" {
			t.Fatalf("仍存在的人物引用不应被误清: %+v", cam)
		}
	}
	if len(res.Warnings) == 0 {
		t.Fatal("清理 lookAt 应提醒")
	}
}

func TestApplyDirector_ValidationAndLimits(t *testing.T) {
	for _, tc := range []struct{ name, ops, want string }{
		{"未知人物", `[{"op":"update_actor","id":"missing","label":"x"}]`, "不存在"},
		{"未知 lookAt", `[{"op":"add_camera","id":"c9","position":[0,1,1],"target":[0,0,0],"lookAt":"missing"}]`, "不存在"},
		{"glb 道具不能新建", `[{"op":"add_prop","kind":"glb"}]`, "glb"},
		{"非法画幅", `[{"op":"update_camera","id":"c1","aspectRatio":"0:1"}]`, "aspectRatio"},
		{"非法 fov", `[{"op":"update_camera","id":"c1","fov":200}]`, "fov"},
		{"关键帧缺少字段", `[{"op":"update_camera","id":"c1","keys":[{"t":1,"x":1}]}]`, "需为有限数字"},
		{"关键帧时间负数", `[{"op":"update_actor","id":"a1","keys":[{"t":-1,"x":1,"z":1,"yaw":0}]}]`, "不能小于 0"},
		{"非法姿势", `[{"op":"update_actor","id":"a1","posePreset":"flying"}]`, "posePreset"},
		{"删除当前机位后清理", `[{"op":"remove_camera","id":"c1"}]`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := mustParse(t, directorV2Payload(t, directorV2BaseState))
			_, err := canvasgraph.ApplyDirector(g, "n_dir", mustDirectorOps(t, tc.ops), opts())
			if tc.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("应报含 %q 的错误，得到 %v", tc.want, err)
			}
		})
	}

	g := mustParse(t, directorV2Payload(t, `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`))
	var adds []string
	for i := 0; i < canvasgraph.DirectorMaxActors; i++ {
		adds = append(adds, `{"op":"add_actor"}`)
	}
	res, err := canvasgraph.ApplyDirector(g, "n_dir", mustDirectorOps(t, "["+strings.Join(adds, ",")+"]"), opts())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := canvasgraph.ApplyDirector(res.Graph, "n_dir", mustDirectorOps(t, `[{"op":"add_actor"}]`), opts()); err == nil || !strings.Contains(err.Error(), "最多 8 个") {
		t.Fatalf("超过人物上限应拒绝: %v", err)
	}

	v1 := mustParse(t, `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","stage3d":{"version":1,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}}}],"edges":[]}`)
	if _, err := canvasgraph.ApplyDirector(v1, "n_dir", mustDirectorOps(t, `[{"op":"set_stage","duration":6}]`), opts()); err == nil || !strings.Contains(err.Error(), "v1") {
		t.Fatalf("v1 应拒绝编排: %v", err)
	}
}

func directorField(value any, key string) string {
	row, _ := value.(map[string]any)
	text, _ := row[key].(string)
	return text
}
