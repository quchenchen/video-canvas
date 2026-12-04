package repository_test

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"gorm.io/gorm"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/migration"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/utils"
	"video-canvas/internal/repository"
	"video-canvas/internal/router"
	"video-canvas/internal/service"
	"video-canvas/migrations"
)

func projectCreditDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := isolatedDB(t)
	previous := make(fstest.MapFS)
	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.Name() >= "0087" {
			continue
		}
		data, err := migrations.FS.ReadFile(entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		previous[entry.Name()] = &fstest.MapFile{Data: data}
	}
	if err := migration.Run(context.Background(), db, migration.Options{FS: previous}); err != nil {
		t.Fatal(err)
	}
	return db
}

func seedProjectCreditHistory(t *testing.T, db *gorm.DB) {
	t.Helper()
	sql := []string{
		`INSERT INTO drama_projects (id, user_id, canvas_project_id, title, source_text, style_key, created_at) VALUES (20, 7, 10, '短剧', '', '', NOW())`,
		`INSERT INTO canvas_projects (id, user_id, title, payload_json, drama_id, created_at, deleted_at)
		 VALUES (10, 7, '主画布', '{}', 20, NOW(), NULL), (11, 7, '旧画布', '{}', 20, NOW(), NOW()), (12, 7, '普通画布', '{}', NULL, NOW(), NULL)`,
		`INSERT INTO generation_tasks (id, user_id, canvas_project_id, kind, model_id, provider, status, input_json, config_snapshot, next_poll_at, deadline_at)
		 VALUES (30, 8, 10, 'video', 'video-a', 'p', 'succeeded', '{}', '{}', NOW(), NOW()),
		        (31, 7, 11, 'image', 'image-a', 'p', 'succeeded', '{}', '{}', NOW(), NOW()),
		        (32, 7, NULL, 'image', 'image-a', 'p', 'succeeded', '{}', '{}', NOW(), NOW())`,
		`INSERT INTO drama_jobs (id, user_id, drama_id, step, config_snapshot) VALUES (40, 7, 20, 'script', '{"model":{"key":"text-a"}}')`,
		`INSERT INTO drama_episodes (id, user_id, drama_id, no) VALUES (50, 7, 20, 1)`,
		`INSERT INTO drama_segments (id, user_id, episode_id, seq, deleted_at) VALUES (60, 7, 50, 1, NOW())`,
		`INSERT INTO credit_ledger (user_id, type, amount, task_id, created_at) VALUES
		 (8, 'freeze', 100, 30, NOW()), (8, 'settle', 70, 30, NOW()), (8, 'refund', 30, 30, NOW()),
		 (7, 'settle', 20, 31, NOW()), (7, 'settle', 200, 32, NOW())`,
		`INSERT INTO credit_ledger (user_id, type, amount, canvas_id, drama_job_id, drama_segment_id, created_at) VALUES
		 (7, 'settle', 5, 10, NULL, NULL, NOW()), (7, 'settle', 10, NULL, 40, NULL, NOW()), (7, 'settle', 3, NULL, NULL, 60, NOW())`,
		`UPDATE credit_ledger SET note = '分镜表拆分镜' WHERE canvas_id = 10`,
	}
	for _, statement := range sql {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func TestProjectCreditUsageMigrationAndPermission(t *testing.T) {
	ctx := context.Background()
	db := projectCreditDB(t)
	seedProjectCreditHistory(t, db)
	if err := migration.Run(ctx, db, migration.Options{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewProjectCreditUsageRepository(db, true)
	canvas, err := repo.Canvas(ctx, 7, 10, false)
	if err != nil || canvas.TotalCredits != 75 || !canvas.PartialHistory || len(canvas.Models) != 2 {
		t.Fatalf("画布汇总 = %+v, %v", canvas, err)
	}
	drama, err := repo.Drama(ctx, 7, 20)
	if err != nil || drama.TotalCredits != 108 || !drama.PartialHistory || len(drama.Models) != 4 {
		t.Fatalf("全剧汇总 = %+v, %v", drama, err)
	}
	if drama.Models[0].Kind != "video" || drama.Models[0].ModelKey != "video-a" || drama.Models[0].Credits != 70 {
		t.Fatalf("视频模型明细 = %+v", drama.Models[0])
	}
	if _, err := repo.Canvas(ctx, 8, 10, false); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("成员可以读取所有者汇总: %v", err)
	}
	if _, err := repo.Drama(ctx, 8, 20); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("非所有者可以读取全剧汇总: %v", err)
	}
	if _, err := repo.Canvas(ctx, 7, 11, false); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("删除的画布仍可读取: %v", err)
	}
	assertProjectCreditUsageRoutes(t, repo)
}

func assertProjectCreditUsageRoutes(t *testing.T, repo *repository.ProjectCreditUsageRepository) {
	t.Helper()
	routes := projectCreditRoutes(repo)
	for _, target := range []struct {
		path string
		want int64
	}{
		{"/api/v1/canvas/" + idcodec.Encode(10) + "/credit-usage", 75},
		{"/api/v1/dramas/" + idcodec.Encode(20) + "/credit-usage", 108},
	} {
		t.Run(target.path, func(t *testing.T) {
			for _, request := range []struct {
				user uint
				want int
			}{{0, http.StatusUnauthorized}, {8, http.StatusNotFound}, {7, http.StatusOK}} {
				assertCreditResponse(t, routes, request.user, target.path, request.want, target.want)
			}
		})
	}
}

func TestProjectCreditUsageSettlesAgentCallsStartedBeforeMigration(t *testing.T) {
	db := projectCreditDB(t)
	seedProjectCreditHistory(t, db)
	for _, statement := range []string{
		`INSERT INTO user_credits (user_id, balance) VALUES (7, 50)`,
		`INSERT INTO agent_runs (id, session_id, canvas_id, user_id, status, created_at)
		 VALUES (90, 1, 12, 7, 'running', NOW() - INTERVAL '1 hour'), (91, 2, 12, 8, 'completed', NOW())`,
		`INSERT INTO agent_model_calls (id, run_id, user_id, model_key, status, created_at)
		 VALUES (100, 90, 7, 'text-a', 'pending', NOW()), (101, 91, 7, 'text-b', 'pending', NOW())`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := migration.Run(t.Context(), db, migration.Options{}); err != nil {
		t.Fatal(err)
	}
	agentRepo := repository.NewAgentRepository(db)
	for _, callID := range []uint64{100, 101, 100} {
		if _, err := agentRepo.SettleModelCall(t.Context(), repository.SettleCallInput{CallID: callID, UserID: 7, Credits: 10}); err != nil {
			t.Fatal(err)
		}
	}
	repo := repository.NewProjectCreditUsageRepository(db, true)
	usage, err := repo.Canvas(t.Context(), 7, 12, false)
	if err != nil || usage.TotalCredits != 10 || len(usage.Models) != 1 || usage.Models[0].ModelKey != "text-a" {
		t.Fatalf("usage = %+v, err = %v", usage, err)
	}
}

const projectCreditSecret = "test-secret-test-secret-test-secret"

func projectCreditRoutes(repo *repository.ProjectCreditUsageRepository) http.Handler {
	return router.New("test", projectCreditSecret, router.Handlers{
		Health:             &handler.HealthHandler{},
		ProjectCreditUsage: handler.NewProjectCreditUsageHandler(service.NewProjectCreditUsageService(repo)),
		UserState: func(context.Context, uint64) (*middleware.UserState, error) {
			return &middleware.UserState{Role: "user", Status: "active", TokenVersion: 1}, nil
		},
	})
}

func assertCreditResponse(t *testing.T, routes http.Handler, user uint, path string, status int, credits int64) model.ProjectCreditUsage {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, http.NoBody)
	if user != 0 {
		token, _, err := utils.GenerateToken(user, "tester", 1, projectCreditSecret, "test", 1)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res := httptest.NewRecorder()
	routes.ServeHTTP(res, req)
	if res.Code != status {
		t.Fatalf("用户 %d 获得 %d，预期 %d，响应 %s", user, res.Code, status, res.Body)
	}
	var body struct{ Data model.ProjectCreditUsage }
	if status == http.StatusOK {
		if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil || body.Data.TotalCredits != credits || res.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("汇总响应 %s，%v", res.Body, err)
		}
	}
	return body.Data
}

func TestProjectCreditUsageCollaborators(t *testing.T) {
	db := projectCreditDB(t)
	seedProjectCreditHistory(t, db)
	if err := migration.Run(t.Context(), db, migration.Options{}); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO users (id, username, password) VALUES (8, 'editor', 'fixture'), (9, 'viewer', 'fixture'), (13, 'zero-editor', 'fixture')`,
		`UPDATE canvas_projects SET collaboration_active = true, drama_id = NULL WHERE id = 10`,
		`INSERT INTO canvas_viewers (canvas_id, user_id, role) VALUES (10, 8, 'editor'), (10, 9, 'viewer'), (10, 13, 'editor')`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	base := "/api/v1/canvas/" + idcodec.Encode(10) + "/credit-usage"
	routes := projectCreditRoutes(repository.NewProjectCreditUsageRepository(db, true))
	disabled := projectCreditRoutes(repository.NewProjectCreditUsageRepository(db, false))
	assertCreditResponse(t, disabled, 8, base+"?view=personal", http.StatusNotFound, 0)
	assertCreditResponse(t, disabled, 7, base, http.StatusOK, 75)
	assertCreditResponse(t, routes, 7, base+"?view=personal", http.StatusOK, 5)
	assertCreditResponse(t, routes, 8, base+"?view=canvas", http.StatusOK, 75)
	assertCreditResponse(t, routes, 13, base+"?view=personal", http.StatusOK, 0)
	personal := assertCreditResponse(t, routes, 8, base+"?view=personal&user_id=7", http.StatusOK, 70)
	if len(personal.Models) != 1 || personal.Models[0].ModelKey != "video-a" || len(personal.Categories) != 1 || personal.Categories[0].Credits != 70 {
		t.Fatalf("个人模型和分类汇总 = %+v", personal)
	}
	assertCreditResponse(t, routes, 8, base+"?view=invalid", http.StatusBadRequest, 0)
	assertCreditResponse(t, routes, 9, base+"?view=canvas", http.StatusNotFound, 0)
	assertCreditResponse(t, routes, 9, base+"?view=personal", http.StatusNotFound, 0)
	if err := db.Exec(`UPDATE canvas_viewers SET role = 'viewer' WHERE canvas_id = 10 AND user_id = 8`).Error; err != nil {
		t.Fatal(err)
	}
	assertCreditResponse(t, routes, 8, base+"?view=personal", http.StatusNotFound, 0)
	assertCreditResponse(t, routes, 13, base+"?view=canvas", http.StatusOK, 75)
	if err := db.Exec(`UPDATE canvas_projects SET collaboration_active = false WHERE id = 10`).Error; err != nil {
		t.Fatal(err)
	}
	assertCreditResponse(t, routes, 13, base+"?view=canvas", http.StatusNotFound, 0)
	assertCreditResponse(t, routes, 7, base, http.StatusOK, 75)
}

func TestProjectCreditUsageMixedScopeAndModelRename(t *testing.T) {
	ctx := t.Context()
	db := projectCreditDB(t)
	if err := migration.Run(ctx, db, migration.Options{}); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO drama_projects (id, user_id, canvas_project_id, title, source_text, style_key, created_at)
		 VALUES (20, 7, 10, '新短剧', '', '', clock_timestamp()), (21, 8, 11, '交付副本', '', '', clock_timestamp())`,
		`INSERT INTO canvas_projects (id, user_id, title, payload_json, drama_id, created_at)
		 VALUES (10, 7, '主画布', '{}', 20, clock_timestamp()), (11, 8, '副本', '{}', 21, clock_timestamp())`,
		`INSERT INTO credit_ledger (user_id, type, amount, canvas_id, usage_drama_id, usage_kind, usage_model_key) VALUES
		 (8, 'settle', 8, 10, 20, 'video', 'model-a'), (7, 'settle', 4, 10, NULL, 'video', 'model-a'),
		 (7, 'settle', 2, 10, NULL, 'video', 'model-b'), (7, 'settle', 0, 10, NULL, 'image', 'free'),
		 (7, 'initial', 100, 10, 20, '', ''), (7, 'admin_adjust', 50, 10, 20, '', ''), (7, 'recharge', 25, 10, 20, '', '')`,
		`INSERT INTO ai_config_revisions (id, target, target_key, revision_no, body_json, status, created_at) VALUES
		 (70, 'model', 'model-a', 1, '{"label":"同名模型","vendor":"openai"}', 'published', NOW()),
		 (71, 'model', 'model-b', 1, '{"label":"同名模型"}', 'published', NOW())`,
		`INSERT INTO ai_models (key, kind, published_revision_id) VALUES ('model-a', 'video', 70), ('model-b', 'video', 71)`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	repo := repository.NewProjectCreditUsageRepository(db, true)
	report, err := repo.Drama(ctx, 7, 20)
	if err != nil || report.TotalCredits != 14 || report.PartialHistory || len(report.Models) != 2 || len(report.Categories) != 1 || report.Categories[0].Credits != 14 {
		t.Fatalf("全剧重复归属、合计或历史标记错误: %+v, %v", report, err)
	}
	if report.Models[0].Credits != 12 || report.Models[0].ModelName != report.Models[1].ModelName {
		t.Fatalf("同名模型不应合并: %+v", report.Models)
	}
	if report.Models[0].ModelVendor != "openai" || report.Models[1].ModelVendor != "" {
		t.Fatalf("应按模型标识返回目录中的厂商，未配置时留空: %+v", report.Models)
	}
	if err := db.Exec(`UPDATE ai_config_revisions SET body_json = '{"label":"改名后的模型","vendor":"openai"}' WHERE id = 70`).Error; err != nil {
		t.Fatal(err)
	}
	canvas, err := repo.Canvas(ctx, 7, 10, false)
	if err != nil || canvas.TotalCredits != 14 || canvas.Models[0].ModelName != "改名后的模型" || canvas.Models[0].Credits != 12 {
		t.Fatalf("模型改名不应改变历史消耗: %+v, %v", canvas, err)
	}
	copyReport, err := repo.Drama(ctx, 8, 21)
	if err != nil || copyReport.TotalCredits != 0 || copyReport.PartialHistory || len(copyReport.Models) != 0 {
		t.Fatalf("交付副本不应继承消费: %+v, %v", copyReport, err)
	}
}
