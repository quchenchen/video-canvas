package repository_test

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/utils"
	"video-canvas/internal/pkg/ws"
	"video-canvas/internal/repository"
)

func TestCanvasAgentSuggestionDoesNotApplyToRestoredNode(t *testing.T) {
	db, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t, imageCollaborationFixture)
	ctx := t.Context()
	item := model.CanvasAgentSuggestion{ID: strings.Repeat("d", 64), CanvasID: project.ID, ActorID: owner,
		Epoch: project.CollaborationEpoch, Status: "pending",
		Changes: datatypes.JSON(fmt.Appendf(nil, `[{"kind":"node","id":"node","recordBase":%d,"fields":{"data.prompt":"旧节点建议"}}]`, project.Revision))}
	if err := db.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	batch := repository.CanvasCollaborationBatch{Epoch: project.CollaborationEpoch, OpID: "delete-suggested-node", BaseRevision: project.Revision,
		Changes: []repository.CanvasCollaborationChange{{Kind: "node", ID: "node", Action: "delete"}}}
	deleted, err := repo.Commit(ctx, owner, project.ID, batch)
	if err != nil || len(deleted.Changes) != 1 {
		t.Fatalf("删除旧节点: %+v %v", deleted, err)
	}
	created, err := repo.Undo(ctx, owner, project.ID, repository.CanvasCollaborationUndo{
		Epoch: project.CollaborationEpoch, OpID: "restore-suggested-node", ExpectedRevision: deleted.Revision,
	})
	if err != nil || len(created.Changes) != 1 {
		t.Fatalf("撤销节点删除: %+v %v", created, err)
	}
	items, err := repo.ListAgentSuggestions(ctx, owner, project.ID, project.CollaborationEpoch)
	if err != nil || len(items) != 1 || items[0].Available {
		t.Fatalf("建议不能用于恢复后的新记录版本: %+v %v", items, err)
	}
	apply := true
	req := model.CanvasAgentSuggestionDecision{Epoch: project.CollaborationEpoch, Revision: created.Revision, Apply: &apply}
	if _, err := repo.DecideAgentSuggestion(ctx, owner, project.ID, item.ID, req); !errors.Is(err, repository.ErrRevisionConflict) {
		t.Fatalf("后端应拒绝应用失去原记录的建议: %v", err)
	}
}

func TestCanvasAgentSuggestionHTTP(t *testing.T) {
	address := os.Getenv("TEST_REDIS_ADDR")
	if address == "" {
		t.Skip("需要 TEST_REDIS_ADDR")
	}
	db, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t, imageCollaborationFixture)
	shares := repository.NewCanvasShareRepository(db)
	upstream := redis.NewClient(&redis.Options{Addr: address})
	t.Cleanup(func() { _ = upstream.Close() })
	code := idcodec.Encode(project.ID)
	room := ws.CanvasCollaborationChannel(code)
	server := canvasLoadServer(t, db, repo, shares, upstream, project.ID, room, nil)
	token, _, err := utils.GenerateToken(uint(owner), "", 1, canvasLoadSecret, "test", 1)
	if err != nil {
		t.Fatal(err)
	}
	client := &canvasLoadClient{ctx: t.Context(), server: server, token: token,
		base: "/api/v1/canvas/" + code + "/collaboration"}
	path := client.base + "/agent-suggestions"
	seed := func(letter string, created time.Time) string {
		t.Helper()
		item := model.CanvasAgentSuggestion{ID: strings.Repeat(letter, 64), CanvasID: project.ID, ActorID: owner,
			Epoch: project.CollaborationEpoch, Status: "pending", CreatedAt: created,
			Changes: datatypes.JSON(`[{"kind":"node","id":"node","fields":{"data.prompt":"建议内容"}}]`)}
		if err := db.Create(&item).Error; err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	active := seed("a", time.Now())
	expired := seed("b", time.Now().Add(-8*24*time.Hour))
	dismissed := seed("c", time.Now())
	if err := client.request(http.MethodGet, path, nil, nil); err == nil || !strings.Contains(err.Error(), `响应 400: {"code":10001`) {
		t.Fatalf("缺失代数应返回 400/10001, 得到 %v", err)
	}
	var items []repository.CanvasAgentSuggestionReview
	if err := client.request(http.MethodGet, fmt.Sprintf("%s?epoch=%d", path, project.CollaborationEpoch), nil, &items); err != nil || len(items) != 2 {
		t.Fatalf("仅返回待处理且未过期的建议: %+v %v", items, err)
	}
	verifyCanvasSuggestionHTTPDecisions(t, client, project, active, expired, dismissed)
}

func verifyCanvasSuggestionHTTPDecisions(t *testing.T, client *canvasLoadClient, project *model.CanvasProject, active, expired, dismissed string) {
	t.Helper()
	path := client.base + "/agent-suggestions/"
	body := func(apply bool, revision uint64) []byte {
		return fmt.Appendf(nil, `{"epoch":%d,"revision":%d,"apply":%t}`, project.CollaborationEpoch, revision, apply)
	}
	if err := client.request(http.MethodPost, path+expired, body(true, project.Revision), nil); err == nil || !strings.Contains(err.Error(), "响应 404") {
		t.Fatalf("过期建议应返回 404, 得到 %v", err)
	}
	var outcome repository.CanvasAgentSuggestionOutcome
	if err := client.request(http.MethodPost, path+active, body(true, project.Revision+1), &outcome); err == nil || !strings.Contains(err.Error(), "响应 409") {
		t.Fatalf("无效比较版本应返回 409, 得到 %v", err)
	}
	if err := client.request(http.MethodPost, path+active, body(true, project.Revision), &outcome); err != nil || outcome.Status != "applied" || outcome.Revision != project.Revision+1 {
		t.Fatalf("应用建议: %+v %v", outcome, err)
	}
	if err := client.request(http.MethodPost, path+active, body(true, project.Revision), &outcome); err != nil || outcome.Status != "applied" || outcome.Revision != project.Revision+1 {
		t.Fatalf("重复应用应复用结果: %+v %v", outcome, err)
	}
	if err := client.request(http.MethodPost, path+dismissed, body(false, project.Revision), &outcome); err != nil || outcome.Status != "dismissed" || outcome.Revision != project.Revision+1 {
		t.Fatalf("放弃建议不推进画布版本: %+v %v", outcome, err)
	}
}
