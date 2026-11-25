package canvasgraph_test

import (
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

// buildMeta 取节点内嵌的人物捏合配方数据。
func buildMeta(t *testing.T, n canvasgraph.Node) map[string]any {
	t.Helper()
	meta, ok := n.Data()["characterBuild"].(map[string]any)
	if !ok {
		t.Fatalf("节点没有 characterBuild 数据：%v", n.Data())
	}
	return meta
}

func TestCreateCharacterBuild_BuildsRecipe(t *testing.T) {
	res, err := applyOps(t, basePayload, `[{"op":"create_node","tempId":"cb","kind":"character_build","label":"林夏",
		"characterBuild":{"portrait":{"source":"upload","assetId":"101"},"costume":{"source":"gallery","id":"summer_001"},
		"pose":{"source":"upload","assetId":"202"},"stylePreset":"realistic"}}]`)
	if err != nil {
		t.Fatal(err)
	}
	n := node(t, res.Graph, res.IDMap["cb"])
	d := n.Data()
	if d["kind"] != "character_build" || d["label"] != "林夏" {
		t.Fatalf("捏合节点字段不对：%v", d)
	}
	meta := buildMeta(t, n)
	portrait, _ := meta["portrait"].(map[string]any)
	if portrait["source"] != "upload" || portrait["assetId"] != "101" {
		t.Errorf("人像槽不对：%v", portrait)
	}
	costume, _ := meta["costume"].(map[string]any)
	if costume["source"] != "gallery" || costume["id"] != "summer_001" {
		t.Errorf("服装槽不对：%v", costume)
	}
	if meta["stylePreset"] != "realistic" {
		t.Errorf("画风不对：%v", meta["stylePreset"])
	}
}

func TestCreateCharacterBuild_RejectsBadInput(t *testing.T) {
	for raw, want := range map[string]string{
		`[{"op":"create_node","kind":"character_build","characterBuild":{"portrait":{"source":"gallery"}}}]`:                        "id",
		`[{"op":"create_node","kind":"character_build","characterBuild":{"pose":{"source":"upload"}}}]`:                             "assetId",
		`[{"op":"create_node","kind":"character_build","characterBuild":{"costume":{"source":"bad"}}}]`:                             "source",
		`[{"op":"create_node","kind":"character_build","characterBuild":{"portrait":{"source":"upload","id":"1","assetId":"2"}}}]`: "不能带内置库 id",
		`[{"op":"create_node","kind":"image","characterBuild":{"portrait":{"source":"gallery","id":"1"}}}]`:                         "人物捏合",
	} {
		if _, err := applyOps(t, basePayload, raw); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s：应报含「%s」的错，得到 %v", raw, want, err)
		}
	}
}

func TestUpdateCharacterBuild_MergesSlots(t *testing.T) {
	payload := `{"nodes":[{"id":"n_cb","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"character_build","label":"林夏",
		"characterBuild":{"portrait":{"source":"upload","assetId":"101"},"costume":null,"pose":null,"stylePreset":""}}}],"edges":[]}`
	res, err := applyOps(t, payload, `[{"op":"update_node","id":"n_cb","characterBuild":{"costume":{"source":"gallery","id":"c1"},"stylePreset":"anime"}}]`)
	if err != nil {
		t.Fatal(err)
	}
	meta := buildMeta(t, node(t, res.Graph, "n_cb"))
	if portrait, _ := meta["portrait"].(map[string]any); portrait["assetId"] != "101" {
		t.Errorf("未改的人像槽不能被冲掉：%v", meta["portrait"])
	}
	if costume, _ := meta["costume"].(map[string]any); costume["id"] != "c1" {
		t.Errorf("改后的服装槽不对：%v", meta["costume"])
	}
	if meta["stylePreset"] != "anime" {
		t.Errorf("改后的画风不对：%v", meta["stylePreset"])
	}
}

// cbPayload：捏合节点（人像上传 101、服装上传 202、姿势内置库），连到一个图片节点当参考。
const cbPayload = `{"nodes":[
  {"id":"cb","type":"canvas","data":{"kind":"character_build","label":"林夏",
   "characterBuild":{"portrait":{"source":"upload","assetId":"101"},"costume":{"source":"upload","assetId":"202"},"pose":{"source":"gallery","id":"P001"},"stylePreset":"realistic"}}},
  {"id":"img","type":"canvas","data":{"kind":"image","label":"成图","model":"seedream-4"}}
],"edges":[{"id":"e1","source":"cb","target":"img"}]}`

func TestGeneration_CharacterBuildAssemblesPromptAndRefs(t *testing.T) {
	src, err := canvasgraph.Generation(mustParse(t, cbPayload), "cb")
	if err != nil {
		t.Fatal(err)
	}
	// 提示词按「图1人像 + 图2服装」组装，gallery 姿势槽只描述不进编号
	for _, want := range []string{"图1", "图2", "人物", "服装", "姿势", "写实"} {
		if !strings.Contains(src.Prompt, want) {
			t.Errorf("提示词应含 %q：%q", want, src.Prompt)
		}
	}
	// 三槽位里 upload 的素材应作为手动参考进 params.images
	refs := src.RefIDs([]string{"image"}, func(string) int { return 9 })
	got := join(refs["image"])
	if got != "101,202" {
		t.Errorf("参考图应含人像101、服装202（内置库姿势不进编号）：%v", got)
	}
}

func TestGeneration_CharacterBuildAsUpstreamIsImageRef(t *testing.T) {
	// 捏合节点有产物后，连到图片节点时按图片素材当参考
	payload := strings.Replace(cbPayload, `"label":"林夏"`, `"label":"林夏","assetId":"999","status":"done"`, 1)
	src, err := canvasgraph.Generation(mustParse(t, payload), "img")
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, a := range src.Assets {
		kinds = append(kinds, a.Kind+":"+a.AssetID)
	}
	if strings.Join(kinds, ",") != "image:999" {
		t.Fatalf("捏合节点产物应作为图片素材当参考：%v", kinds)
	}
}

func TestGeneration_EmptyCharacterBuildPrompt(t *testing.T) {
	payload := `{"nodes":[{"id":"cb","type":"canvas","data":{"kind":"character_build","label":"空配方",
		"characterBuild":{"portrait":null,"costume":null,"pose":null,"stylePreset":""}}}],"edges":[]}`
	src, err := canvasgraph.Generation(mustParse(t, payload), "cb")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(src.Prompt, "先选择") {
		t.Errorf("空配方应提示先选参考：%q", src.Prompt)
	}
}
