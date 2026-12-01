package canvasgraph_test

import (
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

func TestScriptDocumentsFollowEpisodeIdentity(t *testing.T) {
	g, _ := canvasgraph.Parse([]byte(`{"nodes":[{"id":"mine","data":{"kind":"script","text":"我的便签"}}]}`))
	doc := canvasgraph.ScriptDocument{Key: "abc", Doc: "episode", Episode: 2, Label: "分集剧本 · 第 2 集", Text: "小熊：来了。"}
	first := canvasgraph.SyncScriptDocuments(g, []canvasgraph.ScriptDocument{doc})
	n := first.Graph.Node("script_abc")
	if n == nil || n.Data()["text"] != doc.Text {
		t.Fatal("剧本没有进入画布")
	}
	n.SetPosition(canvasgraph.Point{X: 12, Y: 47})
	doc.Episode, doc.Text = 1, "小熊：回来啦。"
	next := canvasgraph.SyncScriptDocuments(first.Graph, []canvasgraph.ScriptDocument{doc})
	n = next.Graph.Node(n.ID())
	if n.Position().Y != 47 || n.Data()["text"] != doc.Text || next.Graph.Node("mine") == nil {
		t.Fatal("改稿或集号补位丢失节点")
	}
	if res := canvasgraph.SyncScriptDocuments(next.Graph, []canvasgraph.ScriptDocument{doc}); len(res.Changes) != 0 {
		t.Fatal("重读应幂等")
	}
}
