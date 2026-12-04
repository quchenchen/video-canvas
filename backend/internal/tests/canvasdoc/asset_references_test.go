package canvasdoc_test

import (
	"testing"

	"video-canvas/internal/canvasdoc"
)

func TestAudioReferenceUses(t *testing.T) {
	raw := []byte(`{"nodes":[
		{"id":"role","data":{"kind":"character","label":"角色","character":{"name":"林夏","voice":{"mode":"audio","assetId":"7"}},"drama":{"episodes":[3]}}},
		{"id":"audio","data":{"kind":"audio","label":"旁白","assetId":"7","drama":{"episodes":[3]}}},
		{"id":"cut","data":{"kind":"cut","label":"成片","timeline":{"tracks":[{"kind":"audio","clips":[{"type":"audio","host":{"assetId":"7","media":"audio"}}]}]}}},
		{"id":"other","data":{"kind":"image","assetId":"8","taskInput":{"assetId":"7"}}},
		{"id":"history","data":{"kind":"audio","label":"历史音色","assetId":"7","activeOutputId":"current","outputs":[{"id":"old","assetId":"7"},{"id":"current","assetId":"8"}]}}
	]}`)

	refs, err := canvasdoc.AudioReferenceUses(raw, "7")
	if err != nil {
		t.Fatalf("解析引用失败：%v", err)
	}
	if len(refs) != 3 {
		t.Fatalf("期望 3 处活跃音频引用，得到 %+v", refs)
	}
	want := []struct {
		typ, node, name string
		episode         int
	}{
		{"character_voice", "role", "林夏", 3},
		{"audio_node", "audio", "旁白", 3},
		{"timeline_audio", "cut", "成片", 0},
	}
	for i, w := range want {
		if refs[i].Type != w.typ || refs[i].NodeID != w.node || refs[i].NodeName != w.name || refs[i].EpisodeNo != w.episode {
			t.Fatalf("第 %d 处引用不对：%+v，期望 %+v", i, refs[i], w)
		}
	}
}

func TestAudioPromptReferencesResolveOnlyCurrentAudioNodes(t *testing.T) {
	raw := []byte(`{"nodes":[
		{"id":"voice","data":{"kind":"character","character":{"name":"林夏","voice":{"mode":"audio","assetId":"7"}}}},
		{"id":"audio","data":{"kind":"audio","label":"旁白音色","assetId":"8","activeOutputId":"current","outputs":[{"id":"old","assetId":"7"},{"id":"current","assetId":"8"}]}},
		{"id":"stale","data":{"kind":"audio","label":"旧音色","assetId":"7","activeOutputId":"new","outputs":[{"id":"old","assetId":"7"},{"id":"new","assetId":"8"}]}},
		{"id":"text","data":{"kind":"text","label":"文字节点","assetId":"7"}}
	]}`)
	prompt := `@[林夏](voice) [Shot 2] @[旁白](audio) @[林夏](voice) @[旁白](stale) @[文字](text) @[不存在](missing)`

	refs, err := canvasdoc.AudioPromptReferences(raw, prompt, "7")
	if err != nil {
		t.Fatalf("解析音频提示词引用失败：%v", err)
	}
	if len(refs) != 2 {
		t.Fatalf("只应保留指向当前音频音色和当前音频节点的引用：%+v", refs)
	}
	if refs[0].NodeID != "voice" || refs[0].NodeName != "林夏" || refs[0].MentionedName != "林夏" || refs[0].ShotNo != 0 {
		t.Fatalf("角色音色引用定位错误：%+v", refs[0])
	}
	if refs[1].NodeID != "voice" || refs[1].ShotNo != 2 {
		t.Fatalf("镜头号或重复引用位置错误：%+v", refs[1])
	}
}

func TestAudioPromptReferencesRejectsMalformedPayload(t *testing.T) {
	if _, err := canvasdoc.AudioPromptReferences([]byte(`{"nodes":`), "@[x](n)", "7"); err == nil {
		t.Fatal("损坏画布应返回解析错误")
	}
}

func TestAudioReferenceUsesRejectsMalformedPayload(t *testing.T) {
	if _, err := canvasdoc.AudioReferenceUses([]byte(`{"nodes":`), "7"); err == nil {
		t.Fatal("损坏画布应返回解析错误")
	}
}
