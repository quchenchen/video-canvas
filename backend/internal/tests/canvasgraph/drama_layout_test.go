package canvasgraph_test

import (
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

func TestDramaLayoutPairsSegmentsAndKeepsManualGroups(t *testing.T) {
	g, err := canvasgraph.Parse([]byte(`{"nodes":[
		{"id":"board","data":{"kind":"image","drama":{"episodes":[2],"board":{"segmentId":"s"}}}},
		{"id":"video_s","data":{"kind":"video","drama":{"episodes":[2],"video":{"segmentId":"s"}}}},
		{"id":"manual","type":"group","data":{"label":"我的组"}},
		{"id":"asset","parentId":"manual","data":{"kind":"image","drama":{"type":"scene","name":"家"}}}
	],"edges":[{"id":"edge","source":"board","target":"video_s"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	canvasgraph.GroupDramaNodes(g, nil)
	b, v := g.Node("board"), g.Node("video_s")
	if b.ParentID() == "" || b.ParentID() != v.ParentID() || b.Position().Y != v.Position().Y || b.Position().X >= v.Position().X {
		t.Fatalf("片段配对失败: %v %v", b, v)
	}
	before := g.Clone()
	canvasgraph.GroupDramaNodes(g, nil)
	if len(canvasgraph.Diff(before, g)) != 0 || g.Node("asset").ParentID() != "manual" || len(g.Edges) != 1 {
		t.Fatal("重复整理或手动分组受影响")
	}
}

func TestDramaLayoutVideoFirstAndUngroup(t *testing.T) {
	g, _ := canvasgraph.Parse(nil)
	v := canvasgraph.SegmentVideo{SegmentID: "s1", Episode: 2, Seq: 1}
	g = canvasgraph.SyncSegmentVideos(g, []canvasgraph.SegmentVideo{v}, "").Graph
	video := g.Node("video_s1")
	group := video.ParentID()
	if group == "" {
		t.Fatal("新视频应自动入组")
	}
	g.Node(group).Data()["label"] = "待审"
	g = canvasgraph.SyncBoards(g, 2, []canvasgraph.BoardSegment{{ID: "s1", NewID: "b", Seq: 1}}).Graph
	b := g.Node("b")
	if b.ParentID() != group || b.Position().Y != video.Position().Y || b.Position().X >= video.Position().X {
		t.Fatal("后生成的故事板应补到视频左侧")
	}
	g = canvasgraph.RemoveDramaEpisode(g, 1).Graph
	if g.Node(group).Label() != "待审" || g.Node(group).Data()["dramaGroup"] != "production-1" {
		t.Fatal("集号补位丢失组身份或手动命名")
	}
	res, err := canvasgraph.Delete(g, []string{group}, nil)
	if err != nil {
		t.Fatal(err)
	}
	v.Episode = 1
	newVideo := canvasgraph.SegmentVideo{SegmentID: "s2", Episode: 1, Seq: 2}
	g = canvasgraph.SyncSegmentVideos(res.Graph, []canvasgraph.SegmentVideo{v, newVideo}, "").Graph
	if g.Node("video_s2").ParentID() != "" {
		t.Fatal("手动解组后生成不应恢复组框")
	}
	canvasgraph.GroupDramaNodes(g, nil)
	if g.Node("video_s2").ParentID() == "" {
		t.Fatal("显式整理应恢复归组")
	}
}
