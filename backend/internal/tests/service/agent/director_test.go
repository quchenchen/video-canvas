package agent_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/canvasdoc"
)

const directorServiceLegacyPayload = `{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"旧导演台","scene":{"version":1,"duration":5,"activeCameraId":"c2","characters":[{"id":"a1","name":"主角","model":"female","pose":"talk","scale":1,"x":0,"z":0,"yaw":0,"keys":[]}],"props":[],"cameras":[{"id":"c1","name":"正面","aspect":"16:9","x":0,"y":1.6,"z":4,"yaw":0,"pitch":0,"fov":50,"lookAt":"a1","keys":[]},{"id":"c2","name":"侧面","aspect":"4:3","x":3,"y":1.6,"z":3,"yaw":-30,"pitch":-10,"fov":40,"keys":[]}],"thumb":{"assetId":"123","url":"/files/123.png"}}}}],"edges":[]}`

func TestDirectorTools_RequireReadAndMigrateLegacy(t *testing.T) {
	// 未读就改已有导演台：整批拒绝，不写画布、不记改动。
	b := newBridgeEnv(t)
	b.repo.canvas.PayloadJSON = []byte(directorServiceLegacyPayload)
	rc := platformCtx(901001, "all")
	write := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{{"op": "update_actor", "id": "a1", "label": "新名字"}}}
	res := execPlatform(context.Background(), t, b, rc, "unread", "canvas_director_apply_ops", write)
	if !res.IsError || !strings.Contains(res.Content, "canvas_director_get_state") {
		t.Fatalf("未读修改导演台应提示先读状态: %+v", res)
	}
	if len(b.repo.muts) != 0 || string(b.repo.canvas.PayloadJSON) != directorServiceLegacyPayload {
		t.Fatal("拒绝时不应写入或记录改动")
	}

	// 读摘要会记录已读，并隐藏素材 id/地址；旧档给内存迁移视图。
	read := execPlatform(context.Background(), t, b, rc, "read", "canvas_director_get_state", map[string]any{"nodeId": "n_dir"})
	if read.IsError {
		t.Fatal(read.Content)
	}
	for _, want := range []string{`"dataVersion":"legacy"`, `"migratesOnEdit":true`, `"nodeId":"n_dir"`} {
		if !strings.Contains(read.Content, want) {
			t.Errorf("读摘要缺少 %s: %s", want, read.Content)
		}
	}
	for _, secret := range []string{"assetId", "/files/123", "n_1"} {
		if strings.Contains(read.Content, secret) {
			t.Errorf("读摘要不应暴露 %s: %s", secret, read.Content)
		}
	}

	// 只改 current camera 不算有效修改，不迁移、不写入，但返回提醒与新摘要。
	active := execPlatform(context.Background(), t, b, rc, "active", "canvas_director_apply_ops", map[string]any{
		"nodeId": "n_dir", "ops": []map[string]any{{"op": "set_stage", "activeCameraId": "c1"}},
	})
	if active.IsError {
		t.Fatal(active.Content)
	}
	var activeOut struct {
		Warnings []string       `json:"warnings"`
		Summary  map[string]any `json:"summary"`
	}
	if err := json.Unmarshal([]byte(active.Content), &activeOut); err != nil {
		t.Fatal(err)
	}
	if len(activeOut.Warnings) == 0 || activeOut.Summary["dataVersion"] != "legacy" || len(b.repo.muts) != 0 {
		t.Fatalf("只改当前机位不应迁移或写入: %s / muts=%d", active.Content, len(b.repo.muts))
	}

	// 首次有效修改迁移为 v2，保留旧 scene 原文。
	write["ops"] = []map[string]any{{"op": "update_actor", "id": "a1", "label": "新名字"}}
	res = execPlatform(context.Background(), t, b, rc, "migrate", "canvas_director_apply_ops", write)
	if res.IsError {
		t.Fatal(res.Content)
	}
	if len(b.repo.muts) != 1 || b.repo.muts[0].Kind != "director" {
		t.Fatalf("应记录一条 director 改动: %+v", b.repo.muts)
	}
	g := mustParseGraph(t, b.repo)
	data := g.Node("n_dir").Data()
	stage, ok := data["stage3d"].(map[string]any)
	if !ok || !canvasdoc.ValidStage3D(stage) {
		t.Fatalf("写回的 stage3d 应合法: %+v", data["stage3d"])
	}
	var beforePayload struct {
		Nodes []struct {
			Data map[string]any `json:"data"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(directorServiceLegacyPayload), &beforePayload); err != nil {
		t.Fatal(err)
	}
	sceneOld, _ := json.Marshal(beforePayload.Nodes[0].Data["scene"])
	sceneNow, _ := json.Marshal(g.Node("n_dir").Data()["scene"])
	if string(sceneOld) != string(sceneNow) {
		t.Fatalf("旧 scene 恢复副本不应被改写: got=%s want=%s", sceneNow, sceneOld)
	}
	encoded, _ := json.Marshal(data)
	if strings.Contains(string(encoded), "旧导演台") == false {
		t.Fatalf("节点标题应保留: %s", encoded)
	}
}

func TestDirectorTools_CreateAndGetState(t *testing.T) {
	b := newBridgeEnv(t)
	b.repo.canvas.PayloadJSON = []byte(`{"nodes":[],"edges":[]}`)
	rc := platformCtx(901002, "all")
	create := map[string]any{"ops": []map[string]any{
		{"op": "create", "label": "雨夜导演台", "position": map[string]any{"x": 100, "y": 200}},
		{"op": "add_actor", "id": "hero", "label": "主角", "figureModel": "female", "posePreset": "walk"},
		{"op": "add_camera", "id": "cam1", "label": "主镜头", "position": []float64{0, 1.6, 4}, "target": []float64{0, 1.2, 0}, "lookAt": "hero"},
		{"op": "add_prop", "id": "prop1", "kind": "chair", "label": "椅子", "position": []float64{1, 0, 1}},
	}}
	res := execPlatform(context.Background(), t, b, rc, "create", "canvas_director_apply_ops", create)
	if res.IsError {
		t.Fatal(res.Content)
	}
	var out struct {
		NodeID  string `json:"node_id"`
		Summary struct {
			NodeID string `json:"nodeId"`
			Counts struct {
				Actors  int `json:"actors"`
				Cameras int `json:"cameras"`
				Props   int `json:"props"`
			} `json:"counts"`
		} `json:"summary"`
	}
	if err := json.Unmarshal([]byte(res.Content), &out); err != nil {
		t.Fatal(err)
	}
	if out.NodeID == "" || out.Summary.NodeID != out.NodeID || out.Summary.Counts.Actors != 2 || out.Summary.Counts.Cameras != 2 || out.Summary.Counts.Props != 1 {
		t.Fatalf("新建导演台返回不对: %s", res.Content)
	}
	payload := mustParseGraph(t, b.repo)
	n := payload.Node(out.NodeID)
	if n == nil || n.Kind() != canvasgraph.KindDirector || n.Position().X != 100 || n.Position().Y != 200 {
		t.Fatalf("新建节点不对: %+v", n)
	}
	if !canvasdoc.ValidStage3D(n.Data()["stage3d"]) {
		t.Fatal("新建舞台不合法")
	}

	// 新建后的节点已记为已读，后续可直接经 get_state 的分区读取并修改。
	view := execPlatform(context.Background(), t, b, rc, "read-cams", "canvas_director_get_state", map[string]any{"nodeId": out.NodeID, "section": "cameras"})
	if view.IsError || !strings.Contains(view.Content, "cam1") {
		t.Fatalf("读取机位详情失败: %+v", view)
	}
	update := execPlatform(context.Background(), t, b, rc, "update", "canvas_director_apply_ops", map[string]any{
		"nodeId": out.NodeID, "ops": []map[string]any{{"op": "update_camera", "id": "cam1", "fov": 35}},
	})
	if update.IsError {
		t.Fatal(update.Content)
	}
}

func TestDirectorTools_ReadonlyAndModeGuards(t *testing.T) {
	b := newBridgeEnv(t)
	b.repo.canvas.PayloadJSON = []byte(`{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","stage3d":{"version":1,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}}}],"edges":[]}`)
	rc := platformCtx(901003, "all")
	read := execPlatform(context.Background(), t, b, rc, "read", "canvas_director_get_state", map[string]any{"nodeId": "n_dir"})
	if read.IsError || !strings.Contains(read.Content, `"dataVersion":"v1"`) {
		t.Fatalf("v1 应可读摘要: %+v", read)
	}
	if sec := execPlatform(context.Background(), t, b, rc, "read-actors", "canvas_director_get_state", map[string]any{"nodeId": "n_dir", "section": "actors"}); !sec.IsError {
		t.Fatalf("v1 分区详情应只读拒绝: %+v", sec)
	}
	apply := execPlatform(context.Background(), t, b, rc, "apply", "canvas_director_apply_ops", map[string]any{
		"nodeId": "n_dir", "ops": []map[string]any{{"op": "set_stage", "duration": 6}},
	})
	if !apply.IsError || len(b.repo.muts) != 0 {
		t.Fatalf("v1 应拒绝编排且不写入: %+v", apply)
	}

	// 非画布创作模式不暴露也不执行导演台工具。
	for _, mode := range []string{"script", "prompt"} {
		b2 := newBridgeEnv(t)
		if res := execPlatform(context.Background(), t, b2, platformCtx(901004, mode), "m", "canvas_director_get_state", map[string]any{"nodeId": "n_dir"}); !res.IsError {
			t.Fatalf("%s 模式不应允许导演台读取: %+v", mode, res)
		}
	}
}
