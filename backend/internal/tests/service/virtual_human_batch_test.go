package service_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/service"
)

type batchViewStore struct {
	service.FilingBatchStore
	repo *vhRepo
}

func (store batchViewStore) GetFilingBatch(_ context.Context, userID, id uint64) (*model.FilingBatch, error) {
	return &model.FilingBatch{ID: id, UserID: userID}, nil
}

func (store batchViewStore) ListFilingBatchImages(ctx context.Context, userID, _ uint64) ([]model.VirtualHumanImage, error) {
	return store.repo.ListImages(ctx, userID)
}

func (store batchViewStore) ListFilingBatchItems(ctx context.Context, userID, _ uint64) ([]model.FilingBatchItem, error) {
	images, err := store.repo.ListImages(ctx, userID)
	var items []model.FilingBatchItem
	for _, image := range images {
		items = append(items, model.FilingBatchItem{ImageID: image.ID, AssetID: image.AssetID})
	}
	return items, err
}

func (batchViewStore) ListFilingBatchEvents(context.Context, uint64, uint64, bool) ([]model.FilingBatchEvent, error) {
	return nil, nil
}

func useBatchService(env *vhEnv) {
	env.svc = service.NewVirtualHumanService(service.VirtualHumanDeps{
		Repo: env.repo, Assets: env.assets, AssetRows: env.assets, Views: vhViews{}, Filing: env.filing,
		Client: env.client, Now: func() time.Time { return env.now },
		Workflow: &service.FilingWorkflow{Store: filingTestStore{env.repo}}, Batches: batchViewStore{repo: env.repo},
	})
}

func TestFilingBatchPreviewDoesNotDiscloseOtherUsersAssets(t *testing.T) {
	env := newVHEnv(t)
	useBatchService(env)
	ctx := context.Background()
	created, err := env.svc.Create(ctx, vhUser, "已有", 12)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := env.svc.PreviewFilingBatch(ctx, vhUser, service.FilingBatchRequest{Mode: model.FilingBatchEach, Items: []service.FilingBatchRequestItem{
		{AssetID: 11, Name: "新人物"}, {AssetID: 12, Name: "待处理"}, {AssetID: 20, Name: "视频"}, {AssetID: 30, Name: "其他用户"},
	}})
	if err != nil || len(rows) != 4 {
		t.Fatalf("预检: %+v %v", rows, err)
	}
	if rows[0].State != "ready" || rows[1].Reason != "already_pending" || rows[1].HumanID != created.ID || rows[2].Reason != "image_only" || rows[3].Reason != "asset_missing" {
		t.Fatalf("预检应只返回当前用户已知的素材及归属: %+v", rows)
	}
}

func TestFilingBatchRecoveryKeepsRetryAndReadSeparate(t *testing.T) {
	env := newVHEnv(t)
	useBatchService(env)
	ctx := context.Background()
	fixture := seedFilingBatchStates(t, env)
	result, err := env.svc.ActOnFilingBatch(ctx, vhUser, 1, "retry")
	if err != nil || len(result.Items) != 4 || fixture[0].FilingPhase != model.FilingQueued || fixture[1].FilingNextAt != nil || fixture[2].Status != model.FilingFailed || fixture[3].Status != model.FilingActive {
		t.Fatalf("重试应仅重排明确可重试的失败: %+v %v", result, err)
	}
	if _, err := env.svc.ActOnFilingBatch(ctx, vhUser, 1, "refresh"); err != nil {
		t.Fatal(err)
	}
	if fixture[1].FilingPhase != model.FilingUncertain || fixture[1].FilingName != "original" || fixture[1].FilingNextAt == nil || len(env.client.created) != 0 {
		t.Fatalf("查询应保留原提交，且不得直接发送: %+v", fixture[1])
	}
}

func seedFilingBatchStates(t *testing.T, env *vhEnv) []*model.VirtualHumanImage {
	t.Helper()
	var fixture []*model.VirtualHumanImage
	for index, phase := range []string{model.FilingSubmissionFailed, model.FilingUncertain, model.FilingProcessingFailed, model.FilingActive} {
		created, err := env.svc.Create(context.Background(), vhUser, "人物", uint64(11+index))
		if err != nil {
			t.Fatal(err)
		}
		row := env.repo.images[uint64(created.Images[0].ID)]
		row.FilingPhase, row.FilingNextAt, row.FilingName = phase, nil, "original"
		switch phase {
		case model.FilingSubmissionFailed:
			row.Status, row.FilingCanRetry = model.FilingFailed, true
		case model.FilingProcessingFailed:
			row.Status = model.FilingFailed
		case model.FilingActive:
			row.Status = model.FilingActive
		}
		fixture = append(fixture, row)
	}
	return fixture
}

func TestFilingBatchExportEscapesSheetFormulas(t *testing.T) {
	report := service.FilingBatchFailureReport(&service.FilingBatchView{ID: idcodec.ID(1), Items: []service.FilingBatchItemView{
		{Name: " =1+1\t\n", AssetID: 11, State: "failed"}, {Name: "完成", AssetID: 12, State: "active"},
	}})
	if !strings.Contains(report, "' =1+1  \t11\t\tfailed") || strings.Contains(report, "完成") {
		t.Fatalf("清单应转义表格公式且排除成功项: %q", report)
	}
}
