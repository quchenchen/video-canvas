package canvasgraph

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// dramaSlot 描述节点的业务归属。组名可以手动修改，后续写入按独立的组标记匹配。
type dramaSlot struct {
	key, label, segment, name   string
	lane, order, sequence, side int
}

func slotForDrama(n Node) dramaSlot {
	d, _ := n.Data()["drama"].(map[string]any)
	doc, _ := d["scriptDocument"].(map[string]any)
	if doc != nil && n.ID() == "script_"+str(doc["key"]) {
		if episode := int(num(doc["episode"])); episode > 0 {
			return dramaSlot{key: "episodes", label: "分集剧本", order: 1, sequence: episode, side: sceneOrder(doc, n.Label()), name: n.Label()}
		}
		return dramaSlot{key: "script", label: "剧本资料", sequence: map[string]int{"characters": 1, "locations": 2}[str(doc["doc"])]}
	}
	if slot := productionSlot(n, d); slot.key != "" {
		return slot
	}
	kind := str(d["type"])
	switch kind {
	case "character", "scene", "prop":
		return dramaSlot{key: kind, label: map[string]string{"character": "角色资产", "scene": "场景资产", "prop": "道具资产"}[kind], lane: 1, order: map[string]int{"scene": 1, "prop": 2}[kind], name: str(d["name"])}
	}
	return dramaSlot{}
}

func sceneOrder(doc map[string]any, label string) int {
	if str(doc["scene"]) == "" {
		return 0
	}
	var seq int
	if _, err := fmt.Sscanf(label, "第 %d 场", &seq); err == nil {
		return seq
	}
	var ep int
	if _, err := fmt.Sscanf(label, "%d-%d", &ep, &seq); err == nil {
		return seq
	}
	return 1
}

func productionSlot(n Node, d map[string]any) dramaSlot {
	eps, _ := d["episodes"].([]any)
	if len(eps) != 1 || num(eps[0]) < 1 {
		return dramaSlot{}
	}
	ep := int(num(eps[0]))
	for side, kind := range []string{"board", "video"} {
		binding, _ := d[kind].(map[string]any)
		if segment := str(binding["segmentId"]); segment != "" {
			parts := strings.Split(n.Label(), "·")
			seq, _ := strconv.Atoi(strings.TrimSpace(parts[len(parts)-1]))
			if v, ok := binding["seq"].(float64); ok {
				seq = int(v) + 1
			}
			return dramaSlot{key: fmt.Sprintf("production-%d", ep), label: fmt.Sprintf("第 %02d 集 · 片段制作", ep), lane: 2, order: ep, sequence: seq, segment: segment, side: side}
		}
	}
	return dramaSlot{}
}

type dramaItem struct {
	node Node
	slot dramaSlot
}
type dramaLayout struct {
	graph    *Graph
	pending  map[string]bool
	groups   map[string][]Node
	detached map[string]bool
}

// GroupDramaNodes 将指定的新增节点放进业务组；ids 为 nil 时显式整理全部散点。
// 只改组、父节点和位置，手动组及已有成员的位置都保留。
func GroupDramaNodes(g *Graph, ids map[string]bool) {
	l := dramaLayout{graph: g, pending: map[string]bool{}, groups: map[string][]Node{}, detached: map[string]bool{}}
	byID := indexNodes(g.Nodes)
	var items []dramaItem
	for _, n := range g.Nodes {
		if n.IsGroup() {
			key := str(n.Data()["dramaGroup"])
			l.groups[key] = append(l.groups[key], n)
			continue
		}
		if previous := str(n.Data()["dramaLayoutGroup"]); ids != nil && previous != "" && byID[previous] == nil {
			l.detached[slotForDrama(n).key] = true
		}
		if n.ParentID() != "" || (ids != nil && !ids[n.ID()]) {
			continue
		}
		if slot := slotForDrama(n); slot.key != "" {
			items = append(items, dramaItem{n, slot})
			l.pending[n.ID()] = true
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return dramaLess(items[i].slot, items[j].slot) })
	for _, item := range items {
		if !l.detached[item.slot.key] || len(l.groups[item.slot.key]) > 0 {
			l.place(item)
		}
	}
	if len(items) > 0 {
		g.groupsFirst()
	}
}

func dramaLess(a, b dramaSlot) bool {
	if a.lane != b.lane {
		return a.lane < b.lane
	}
	if a.order != b.order {
		return a.order < b.order
	}
	if a.sequence != b.sequence {
		return a.sequence < b.sequence
	}
	if a.side != b.side {
		return a.side < b.side
	}
	return a.name < b.name
}

func (l *dramaLayout) place(item dramaItem) {
	groups := l.groups[item.slot.key]
	if len(groups) > 1 && item.slot.segment != "" {
		groups = append([]Node{}, groups...)
		sort.SliceStable(groups, func(i, j int) bool {
			_, a := pairedPosition(l.graph.members(groups[i].ID()), item)
			_, b := pairedPosition(l.graph.members(groups[j].ID()), item)
			return a && !b
		})
	}
	for _, grp := range groups {
		pos := l.memberPosition(grp, item)
		frame := dramaFrame(grp, item, pos)
		if !l.blocked(frame, grp.ID()) {
			l.attach(grp, item.node, pos, frame)
			return
		}
	}
	label := item.slot.label
	if len(groups) > 0 {
		label = fmt.Sprintf("%s（%d）", label, len(groups)+1)
	}
	grp := Node{"id": Options{}.newID("g_"), "type": "group", "data": map[string]any{"label": label, "dramaGroup": item.slot.key}}
	pos := l.memberPosition(grp, item)
	frame := dramaFrame(grp, item, pos)
	frame.x = []float64{-1152, 0, 2384}[item.slot.lane]
	for {
		bottom := l.nextFreeY(frame, "")
		if bottom == frame.y {
			break
		}
		frame.y = bottom
	}
	grp.SetPosition(Point{frame.x, frame.y})
	l.graph.Nodes = append(l.graph.Nodes, grp)
	l.groups[item.slot.key] = append(groups, grp)
	l.attach(grp, item.node, pos, frame)
}

func (l *dramaLayout) attach(grp, n Node, p Point, frame rect) {
	grp["width"], grp["height"] = frame.w, frame.h
	n["parentId"] = grp.ID()
	n.Data()["dramaLayoutGroup"] = grp.ID()
	delete(n, "origin")
	n.SetPosition(p)
	delete(l.pending, n.ID())
}

func (l *dramaLayout) blocked(r rect, except string) bool { return l.nextFreeY(r, except) != r.y }

func (l *dramaLayout) nextFreeY(r rect, except string) float64 {
	y := r.y
	for _, n := range l.graph.Nodes {
		if n.ParentID() != "" || n.ID() == except || l.pending[n.ID()] {
			continue
		}
		p := n.Position()
		w, h := dramaSize(n)
		b := rect{p.X, p.Y, w, h}
		if r.intersects(rect{b.x - 128, b.y - 128, b.w + 256, b.h + 256}) {
			y = math.Max(y, b.y+b.h+128)
		}
	}
	return y
}

func dramaSize(n Node) (float64, float64) {
	if n.Width() > 0 && n.Height() > 0 {
		return n.Width(), n.Height()
	}
	return nodeSize(n)
}

func freeMemberPosition(p Point, n Node, members []Node) bool {
	w, h := dramaSize(n)
	r := rect{p.X, p.Y, w, h}
	for _, m := range members {
		mw, mh := dramaSize(m)
		mp := m.Position()
		if r.intersects(rect{mp.X, mp.Y, mw, mh}) {
			return false
		}
	}
	return true
}

func dramaFrame(grp Node, item dramaItem, pos Point) rect {
	w, h := dramaSize(item.node)
	if item.slot.segment != "" {
		w = math.Max(w, (2-float64(item.slot.side))*boardWidth+(1-float64(item.slot.side))*boardColGap)
		h = math.Max(h, 576)
	}
	p := grp.Position()
	return rect{p.X, p.Y, math.Max(grp.Width(), pos.X+w+groupPadX), math.Max(grp.Height(), pos.Y+h+groupPadBottom)}
}

func pairedPosition(members []Node, item dramaItem) (Point, bool) {
	for _, m := range members {
		s := slotForDrama(m)
		if s.segment == item.slot.segment && s.side != item.slot.side {
			mw, _ := dramaSize(m)
			x := m.Position().X + mw + boardColGap
			if item.slot.side == 0 {
				w, _ := dramaSize(item.node)
				x = m.Position().X - w - boardColGap
			}
			if x >= groupPadX {
				return Point{x, m.Position().Y}, true
			}
		}
	}
	return Point{}, false
}

func (l *dramaLayout) memberPosition(grp Node, item dramaItem) Point {
	p := Point{groupPadX, groupPadTop}
	members := l.graph.members(grp.ID())
	if item.slot.segment != "" {
		p.X += float64(item.slot.side) * (boardWidth + boardColGap)
		if pair, ok := pairedPosition(members, item); ok && freeMemberPosition(pair, item.node, members) {
			return pair
		}
	}
	if len(members) == 0 {
		return p
	}
	bottom := groupPadTop
	for _, m := range members {
		_, h := dramaSize(m)
		if item.slot.segment != "" {
			h = math.Max(h, 576)
		}
		bottom = math.Max(bottom, m.Position().Y+h+defaultGapY)
	}
	if item.slot.lane == 1 && len(members)%3 != 0 {
		last := members[len(members)-1]
		w, _ := dramaSize(last)
		candidate := Point{last.Position().X + w + boardColGap, last.Position().Y}
		if freeMemberPosition(candidate, item.node, members) {
			return candidate
		}
	}
	p.Y = bottom
	return p
}

// GroupCreatedDrama 只归入本次刚创建的节点，后台回填或重放不改变手动布局。
func GroupCreatedDrama(before, after *Graph) *Result {
	existing := indexNodes(before.Nodes)
	ids := map[string]bool{}
	members := map[string]bool{}
	for _, n := range after.Nodes {
		members[n.ParentID()] = true
	}
	after.Nodes = slices.DeleteFunc(after.Nodes, func(n Node) bool {
		return n.IsGroup() && str(n.Data()["dramaGroup"]) != "" && !members[n.ID()] && len(before.members(n.ID())) > 0
	})
	for _, n := range after.Nodes {
		if existing[n.ID()] == nil {
			ids[n.ID()] = true
		}
	}
	if len(ids) > 0 {
		GroupDramaNodes(after, ids)
	}
	return &Result{Graph: after, Changes: Diff(before, after)}
}

// shiftProductionGroups 与删集的集号补位同事务执行。节点和组 ID 保持稳定，
// 用户自定义的组名保留；被删除集的组若还有手工成员则作为普通组保留。
func shiftProductionGroups(g *Graph, no int) {
	for _, n := range g.Nodes {
		if !n.IsGroup() {
			continue
		}
		key, ok := strings.CutPrefix(str(n.Data()["dramaGroup"]), "production-")
		if !ok {
			continue
		}
		ep, err := strconv.Atoi(key)
		if err != nil || ep < no {
			continue
		}
		if ep == no {
			delete(n.Data(), "dramaGroup")
			continue
		}
		n.Data()["dramaGroup"] = fmt.Sprintf("production-%d", ep-1)
		old := fmt.Sprintf("第 %02d 集 · 片段制作", ep)
		if label := n.Label(); label == old || strings.HasPrefix(label, old+"（") {
			n.Data()["label"] = fmt.Sprintf("第 %02d 集 · 片段制作", ep-1) + strings.TrimPrefix(label, old)
		}
	}
}
