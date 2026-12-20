package repository_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestCanvasCollaborationStructure(t *testing.T) {
	_, repo, owner, _, _, project := newCollaborationFixture(t)
	ctx := t.Context()
	add := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: "create",
		Changes: []repository.CanvasCollaborationChange{
			{Kind: "edge", ID: "line", Action: "create", Value: json.RawMessage(`{"source":"node","target":"result"}`)},
			{Kind: "node", ID: "result", Action: "create", Value: json.RawMessage(`{"position":{"x":4,"y":6},"data":{"kind":"image","label":"结果"}}`)},
		}}
	if result, err := repo.Commit(ctx, owner, project.ID, add); err != nil || result.Revision != 9 || len(result.Changes) != 2 {
		t.Fatalf("同批连线应可引用同批节点: %+v %v", result, err)
	}
	deleteBatch := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: 8, OpID: "stale-delete",
		Changes: []repository.CanvasCollaborationChange{{Kind: "node", ID: "node", Action: "delete"}}}
	if result, err := repo.Commit(ctx, owner, project.ID, deleteBatch); err != nil || len(result.Conflicts) != 1 || result.Revision != 9 {
		t.Fatalf("已新增相关连线时旧版本不能删除节点: %+v %v", result, err)
	}
	deleteBatch.BaseRevision, deleteBatch.OpID = 9, "delete"
	if result, err := repo.Commit(ctx, owner, project.ID, deleteBatch); err != nil || len(result.Changes) != 2 || result.Revision != 10 {
		t.Fatalf("删除应原子移除节点及相连边: %+v %v", result, err)
	}
	add.BaseRevision, add.OpID = 10, "recreate"
	add.Changes = []repository.CanvasCollaborationChange{{Kind: "node", ID: "node", Action: "create", Value: add.Changes[1].Value}}
	if result, err := repo.Commit(ctx, owner, project.ID, add); err != nil || len(result.Conflicts) != 1 {
		t.Fatalf("删除后的稳定 ID 应保留墓碑: %+v %v", result, err)
	}
	add.OpID = "create-missing-endpoint"
	add.Changes = []repository.CanvasCollaborationChange{{Kind: "edge", ID: "other", Action: "create", Value: json.RawMessage(`{"source":"node","target":"result"}`)}}
	if _, err := repo.Commit(ctx, owner, project.ID, add); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
		t.Fatalf("连线的端点必须存在: %v", err)
	}
}

func TestCanvasCollaborationDeleteGroupReparentsMembers(t *testing.T) {
	_, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t,
		`{"nodes":[{"id":"g","type":"group","position":{"x":100,"y":50},"width":400,"height":300,"data":{"label":"组"}},`+
			`{"id":"m","type":"canvas","parentId":"g","position":{"x":20,"y":30},"data":{"kind":"image","label":"M"}}],"edges":[]}`)
	ctx := t.Context()
	baseRevision := project.Revision
	result, err := repo.Commit(ctx, owner, project.ID, repository.CanvasCollaborationBatch{
		Epoch: project.CollaborationEpoch, BaseRevision: baseRevision, OpID: "delete-group-and-ungroup",
		Changes: []repository.CanvasCollaborationChange{
			{Kind: "node", ID: "m", Fields: map[string]json.RawMessage{
				"parentId": json.RawMessage(`null`), "position": json.RawMessage(`{"x":120,"y":80}`),
			}},
			{Kind: "group", ID: "g", Action: "delete"},
		},
	})
	if err != nil || result.Revision != baseRevision+1 || len(result.Changes) != 2 {
		t.Fatalf("删组同批移出成员应成功：%+v %v", result, err)
	}
	live, _, err := repo.Snapshot(ctx, owner, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var graph struct {
		Nodes []struct {
			ID       string `json:"id"`
			ParentID string `json:"parentId"`
			Position struct{ X, Y float64 }
		}
	}
	if err := json.Unmarshal(live.PayloadJSON, &graph); err != nil {
		t.Fatal(err)
	}
	if len(graph.Nodes) != 1 || graph.Nodes[0].ID != "m" || graph.Nodes[0].ParentID != "" ||
		graph.Nodes[0].Position.X != 120 || graph.Nodes[0].Position.Y != 80 {
		t.Fatalf("删组后成员应保留并回到绝对坐标：%s", live.PayloadJSON)
	}
}

func TestCanvasCollaborationDeleteAfterOwnEdit(t *testing.T) {
	for _, relatedEdge := range []bool{false, true} {
		t.Run(fmt.Sprintf("relatedEdge=%t", relatedEdge), func(t *testing.T) {
			db, repo, owner, editor, _, project := newCollaborationFixtureWithPayload(t,
				`{"nodes":[{"id":"node","type":"canvas"},{"id":"other","type":"canvas"}],"edges":[]}`)
			ctx := t.Context()
			if err := repository.NewCanvasShareRepository(db).GrantRole(ctx, owner, project.ID, editor, model.CanvasRoleEditor); err != nil {
				t.Fatal(err)
			}
			if relatedEdge {
				link := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: "other-link",
					Changes: []repository.CanvasCollaborationChange{{Kind: "edge", ID: "line", Action: "create", Value: json.RawMessage(`{"source":"node","target":"other"}`)}}}
				if _, err := repo.Commit(ctx, editor, project.ID, link); err != nil {
					t.Fatal(err)
				}
			}
			edit, err := repo.Commit(ctx, owner, project.ID, collaborationEdit(project, "local-edit", "data.label", `"编辑后删除"`))
			if err != nil || len(edit.Changes) != 1 {
				t.Fatalf("应确认前序编辑: %+v %v", edit, err)
			}
			batch := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: "local-delete",
				Changes: []repository.CanvasCollaborationChange{{Kind: "node", ID: "node", Action: "delete", RecordBase: edit.Revision + 1}}}
			if _, err := repo.Commit(ctx, owner, project.ID, batch); !errors.Is(err, repository.ErrCanvasCollaborationSession) {
				t.Fatalf("删除不能使用未来的记录版本: %v", err)
			}
			batch.Changes[0].RecordBase = edit.Revision
			result, err := repo.Commit(ctx, owner, project.ID, batch)
			if err != nil {
				t.Fatal(err)
			}
			if relatedEdge {
				if len(result.Conflicts) != 1 || result.Conflicts[0].ID != "line" || len(result.Changes) != 0 || result.Revision != edit.Revision {
					t.Fatalf("其他成员的连线应阻止节点删除: %+v", result)
				}
			} else if len(result.Conflicts) != 0 || len(result.Changes) != 1 || result.Changes[0].Action != "delete" || result.Changes[0].RecordBase != 0 {
				t.Fatalf("应能删除已确认前序编辑的节点: %+v", result)
			}
		})
	}
}

func TestCanvasCollaborationConcurrentDuplicateEdge(t *testing.T) {
	for _, winnerID := range []string{"a-edge", "z-edge"} {
		t.Run(winnerID, func(t *testing.T) {
			db, repo, owner, editor, _, project := newCollaborationFixtureWithPayload(t,
				`{"nodes":[{"id":"node","type":"canvas"},{"id":"other","type":"canvas"}],"edges":[]}`)
			ctx := t.Context()
			if err := repository.NewCanvasShareRepository(db).GrantRole(ctx, owner, project.ID, editor, model.CanvasRoleEditor); err != nil {
				t.Fatal(err)
			}
			winner := collaborationEdgeBatch(project, "winning-link", winnerID)
			confirmed, err := repo.Commit(ctx, owner, project.ID, winner)
			if err != nil || len(confirmed.Changes) != 1 {
				t.Fatalf("应确认第一条连线: %+v %v", confirmed, err)
			}
			loser := collaborationEdgeBatch(project, "concurrent-link", "m-edge")
			loser.Changes = append(loser.Changes, collaborationEdit(project, "label", "data.label", `"同批标题"`).Changes...)
			for range 2 {
				result, err := repo.Commit(ctx, editor, project.ID, loser)
				if err != nil || result.Revision != confirmed.Revision || len(result.Changes) != 0 || len(result.Conflicts) != 1 ||
					result.Conflicts[0].Kind != "edge" || result.Conflicts[0].ID != winnerID || result.Conflicts[0].Revision != confirmed.Revision {
					t.Fatalf("并发重复连线应返回可重试的冲突收据，整批保持原子性: %+v %v", result, err)
				}
			}
			loser.BaseRevision, loser.OpID = confirmed.Revision, "known-duplicate"
			if _, err := repo.Commit(ctx, editor, project.ID, loser); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
				t.Fatalf("基于当前版本仍重复创建连线属于无效操作: %v", err)
			}
		})
	}
}

func collaborationEdgeBatch(project *model.CanvasProject, opID, id string) repository.CanvasCollaborationBatch {
	return repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: opID,
		Changes: []repository.CanvasCollaborationChange{{Kind: "edge", ID: id, Action: "create", Value: json.RawMessage(`{"source":"node","target":"other"}`)}}}
}

func TestCanvasCollaborationStructuralHistoryConverges(t *testing.T) {
	db, repo, owner, editor, _, project := newCollaborationFixture(t)
	ctx := t.Context()
	if err := repository.NewCanvasShareRepository(db).GrantRole(ctx, owner, project.ID, editor, model.CanvasRoleEditor); err != nil {
		t.Fatal(err)
	}
	group := collaborationEdit(project, "group-and-move", "parentId", `"new-group"`)
	group.Changes[0].Fields["position"] = json.RawMessage(`{"x":10,"y":20}`)
	group.Changes = append(group.Changes, repository.CanvasCollaborationChange{
		Kind: "group", ID: "new-group", Action: "create", Value: json.RawMessage(`{"position":{"x":1,"y":2},"data":{"label":"新组"}}`),
	})
	create := collaborationEdit(project, "create-and-connect", "data.label", `"不同账号的标题"`)
	create.Changes = append(create.Changes,
		repository.CanvasCollaborationChange{Kind: "node", ID: "other", Action: "create", Value: json.RawMessage(`{"position":{"x":200,"y":30},"data":{"kind":"image","label":"接续镜头"}}`)},
		repository.CanvasCollaborationChange{Kind: "edge", ID: "link", Action: "create", Value: json.RawMessage(`{"source":"node","target":"other"}`)})
	for index, input := range []struct {
		actor uint64
		batch repository.CanvasCollaborationBatch
	}{{owner, group}, {editor, create}} {
		result, err := repo.Commit(ctx, input.actor, project.ID, input.batch)
		if want := project.Revision + uint64(index) + 1; err != nil || result.Revision != want || len(result.Changes) != len(input.batch.Changes) {
			t.Fatalf("按独立字段并写时整批应通过：%s，%+v，%v", input.batch.OpID, result, err)
		}
		status, err := repo.ReceiptStatus(ctx, input.actor, project.ID, project.CollaborationEpoch, input.batch.OpID)
		if err != nil || status.Result != "applied" || status.Revision != result.Revision {
			t.Fatalf("收据与确认版本不一致：%+v，%v", status, err)
		}
	}
	bad := collaborationEdit(project, "reject-whole-batch", "data.prompt", `"不得保存"`)
	bad.BaseRevision += 2
	bad.Changes = append(bad.Changes, repository.CanvasCollaborationChange{Kind: "edge", ID: "orphan", Action: "create", Value: json.RawMessage(`{"source":"node","target":"missing"}`)})
	if _, err := repo.Commit(ctx, editor, project.ID, bad); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
		t.Fatalf("孤儿连线应拒绝整批操作：%v", err)
	}
	for index, redo := range []bool{false, true} {
		result, err := repo.Undo(ctx, owner, project.ID, repository.CanvasCollaborationUndo{
			Epoch: project.CollaborationEpoch, OpID: fmt.Sprintf("restore-group-%t", redo), Redo: redo,
		})
		if want := project.Revision + uint64(index) + 3; err != nil || result.Revision != want || len(result.Changes) != 2 || len(result.Skipped) != 0 {
			t.Fatalf("个人撤销及重做应仅影响分组和移动：%+v，%v", result, err)
		}
	}
	assertStructuralHistoryConvergence(t, repo, project, owner, editor)
}

func assertStructuralHistoryConvergence(t *testing.T, repo *repository.CanvasCollaborationRepository, project *model.CanvasProject, owner, editor uint64) {
	t.Helper()
	ctx := t.Context()
	want := project.Revision + 4
	live, _, err := repo.Snapshot(ctx, owner, project.ID)
	if err != nil || live.Revision != want {
		t.Fatalf("确认版本应恰好推进四版：%+v，%v", live, err)
	}
	member, _, err := repo.Snapshot(ctx, editor, project.ID)
	if err != nil || member.Revision != want || !jsonEqual(member.PayloadJSON, string(live.PayloadJSON)) {
		t.Fatalf("两位参与者应读取同一图谱与版本：%+v，%v", member, err)
	}
	history, err := repo.HistoricalSnapshot(ctx, owner, project.ID, project.CollaborationEpoch, want)
	if err != nil || !jsonEqual(history.PayloadJSON, string(live.PayloadJSON)) {
		t.Fatalf("历史回放应与权威图谱相同：%+v，%v", history, err)
	}
	var graph struct {
		Nodes []struct {
			ID       string `json:"id"`
			ParentID string `json:"parentId"`
			Data     struct{ Label, Prompt string }
		}
		Edges []struct{ ID, Source, Target string }
	}
	if err := json.Unmarshal(live.PayloadJSON, &graph); err != nil || len(graph.Nodes) != 4 || len(graph.Edges) != 1 {
		t.Fatalf("应保留四个唯一节点与一条确认连线：%s，%v", live.PayloadJSON, err)
	}
	edge := graph.Edges[0]
	if edge.ID != "link" || edge.Source != "node" || edge.Target != "other" {
		t.Fatalf("确认连线错误：%+v", edge)
	}
	ids := make(map[string]bool, len(graph.Nodes))
	for _, node := range graph.Nodes {
		if ids[node.ID] || (node.ID == "node" && (node.ParentID != "new-group" || node.Data.Label != "不同账号的标题" || node.Data.Prompt != "")) {
			t.Fatalf("节点重复，或独立改动丢失，或拒绝批次部分生效：%s", live.PayloadJSON)
		}
		ids[node.ID] = true
	}
	if !ids[edge.Source] || !ids[edge.Target] || !ids["new-group"] {
		t.Fatalf("最终图谱含孤儿关系：%s", live.PayloadJSON)
	}
}

func TestCanvasCollaborationRejectsCreateComposeNode(t *testing.T) {
	_, repo, owner, _, _, project := newCollaborationFixture(t)
	batch := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: "compose-create",
		Changes: []repository.CanvasCollaborationChange{{
			Kind: "node", ID: "compose", Action: "create",
			Value: json.RawMessage(`{"position":{"x":10,"y":20},"data":{"kind":"compose","label":"成片"}}`),
		}}}
	if _, err := repo.Commit(t.Context(), owner, project.ID, batch); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
		t.Fatalf("应关闭协作画布新建 compose 节点入口，实际: %v", err)
	}
	live, _, err := repo.Snapshot(t.Context(), owner, project.ID)
	if err != nil || live.Revision != project.Revision || strings.Contains(string(live.PayloadJSON), `"kind":"compose"`) {
		t.Fatalf("被拒绝的 compose 新建不应写入或推进版本: %+v %v", live, err)
	}
}

func TestCanvasCollaborationRejectsUnsupportedComposeFields(t *testing.T) {
	const raw = `{"nodes":[{"id":"old","type":"canvas","data":{"kind":"compose","label":"旧节点"}}],"edges":[]}`
	_, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t, raw)
	for key, value := range map[string]string{
		"composeOrder": `["clip"]`, "finalAssetId": `"99"`, "finalFingerprint": `"abc123"`,
		"finalDurationMs": `3000`, "finalSegmentCount": `2`,
	} {
		change := repository.CanvasCollaborationChange{Kind: "node", ID: "old", Fields: map[string]json.RawMessage{"data." + key: json.RawMessage(value)}}
		batch := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, BaseRevision: project.Revision, OpID: key, Changes: []repository.CanvasCollaborationChange{change}}
		if _, err := repo.Commit(t.Context(), owner, project.ID, batch); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
			t.Errorf("不应允许写入 %s，实际 %v", key, err)
		}
	}
	fresh, _, err := repo.Snapshot(t.Context(), owner, project.ID)
	if err != nil || fresh.Revision != project.Revision {
		t.Fatalf("拒绝不支持的字段后版本应不变：%+v %v", fresh, err)
	}
}
