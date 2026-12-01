package canvasgraph

import (
	"math"
	"slices"
)

// ScriptDocument 是剧本编辑器拥有的正文。各集用稳定主键绑定，集号仅用于展示。
type ScriptDocument struct {
	Key, Doc, Label, Text string
	Scene                 string
	Episode               int
	Locked                bool
	Sections              []map[string]any
	Optional              bool
}

// SyncScriptDocuments 在画布左侧补齐正文，只更新绑定字段，保留节点位置和用户连线。
func SyncScriptDocuments(g *Graph, docs []ScriptDocument) *Result {
	work := g.Clone()
	wanted := map[string]bool{}
	for _, doc := range docs {
		id := "script_" + doc.Key
		n := work.Node(id)
		if n == nil {
			if doc.Optional {
				continue
			}
			n = Node{"id": id, "type": "canvas", "data": map[string]any{"kind": KindScript}}
			n.SetPosition(scriptPosition(work))
			work.Nodes = append(work.Nodes, n)
		}
		wanted[id] = true
		episodes := []any{}
		if doc.Episode > 0 {
			episodes = append(episodes, float64(doc.Episode))
		}
		binding := map[string]any{"key": doc.Key, "doc": doc.Doc, "episode": float64(doc.Episode), "locked": doc.Locked}
		if doc.Scene != "" {
			binding["scene"] = doc.Scene
		}
		if len(doc.Sections) > 0 {
			sections := make([]any, len(doc.Sections))
			for i, sc := range doc.Sections {
				sections[i] = sc
			}
			binding["sections"] = sections
		}
		d := n.Data()
		d["drama"] = map[string]any{"episodes": episodes, "scriptDocument": binding}
		d["text"], d["label"] = doc.Text, doc.Label
	}
	gone := map[string]bool{}
	work.Nodes = slices.DeleteFunc(work.Nodes, func(n Node) bool {
		meta, _ := n.Data()["drama"].(map[string]any)
		binding, _ := meta["scriptDocument"].(map[string]any)
		if binding == nil || n.ID() != "script_"+str(binding["key"]) || wanted[n.ID()] {
			return false
		}
		gone[n.ID()] = true
		return true
	})
	work.Edges = slices.DeleteFunc(work.Edges, func(e Edge) bool { return gone[e.Source()] || gone[e.Target()] })
	return GroupCreatedDrama(g, work)
}

func scriptPosition(g *Graph) Point {
	p := Point{X: -850}
	for _, n := range g.Nodes {
		r := g.absRect(n)
		if r.x < p.X+600 && r.x+r.w > p.X-48 {
			p.Y = math.Max(p.Y, r.y+r.h+120)
		}
	}
	return p
}
