package service_test

import (
	"context"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service"
)

type filingTestStore struct{ repo *vhRepo }

func (store filingTestStore) DueFilings(_ context.Context, now time.Time, _ int) ([]model.VirtualHumanImage, error) {
	var rows []model.VirtualHumanImage
	for _, row := range store.repo.images {
		if row.FilingNextAt != nil && !row.FilingNextAt.After(now) {
			rows = append(rows, *row)
		}
	}
	return rows, nil
}

func (store filingTestStore) SaveFiling(_ context.Context, row *model.VirtualHumanImage, _ bool) (bool, error) {
	current, found := store.repo.images[row.ID]
	if !found || current.FilingRevision != row.FilingRevision {
		return false, nil
	}
	row.FilingRevision++
	*current = *row
	return true, nil
}

type filingTestClient struct {
	*vhClient
	requests []string
	matches  []string
	found    string
	findErr  error
	detail   provider.FilingAssetDetail
}

func (client *filingTestClient) CreateAsset(ctx context.Context, target provider.FilingTarget, imageURL, name string) (string, error) {
	client.requests = append(client.requests, name)
	return client.vhClient.CreateAsset(ctx, target, imageURL, name)
}

func (*filingTestClient) GetAssetGroup(context.Context, provider.FilingTarget) (provider.FilingGroup, error) {
	return provider.FilingGroup{Type: "AIGC"}, nil
}

func (client *filingTestClient) FindAsset(_ context.Context, _ provider.FilingTarget, groupType, name string) (string, error) {
	client.matches = append(client.matches, groupType+":"+name)
	return client.found, client.findErr
}

func (client *filingTestClient) GetAssetDetail(context.Context, provider.FilingTarget, string) (provider.FilingAssetDetail, error) {
	return client.detail, nil
}

func wireFilingTest(env *vhEnv, client *filingTestClient) {
	env.svc = NewVirtualHumanService(VirtualHumanDeps{
		Repo: env.repo, Canvases: env.canvases, Assets: env.assets, AssetRows: env.assets, Views: vhViews{},
		Filing: env.filing, Client: client, Now: func() time.Time { return env.now },
		Workflow: &FilingWorkflow{Store: filingTestStore{env.repo}, Client: client, LoadTargetKeys: func(_ context.Context, target *provider.FilingTarget) error {
			target.AccessKey, target.SecretKey = "ak", "sk"
			return nil
		}},
	})
}

func tickFiling(t *testing.T, env *vhEnv, elapsed time.Duration) {
	t.Helper()
	env.now = env.now.Add(elapsed)
	if err := env.svc.ProcessDueFilings(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestFilingTimeoutReconcilesAfterRestart(t *testing.T) {
	env := newVHEnv(t)
	client := &filingTestClient{vhClient: env.client}
	wireFilingTest(env, client)
	ctx := context.Background()
	created, err := env.svc.Create(ctx, vhUser, "测试", 11)
	if err != nil || len(client.requests) != 0 || created.Images[0].Phase != model.FilingQueued {
		t.Fatalf("创建时应持久化待提交任务，实际 %v, %v", created, err)
	}
	imageID := uint64(created.Images[0].ID)
	client.createErr = &provider.FilingError{Code: "TransportFailure", RequestID: "original", Uncertain: true}
	tickFiling(t, env, 0)
	if _, err := env.svc.RetryImage(ctx, vhUser, imageID); err == nil {
		t.Fatal("未确认的提交不能重新发送")
	}
	wireFilingTest(env, client)
	client.findErr = &provider.FilingError{Code: "AccessDenied", RequestID: "list"}
	tickFiling(t, env, 0)
	if image := env.repo.images[imageID]; image.FilingRequestID != "original" {
		t.Fatalf("原提交 RequestId 被覆盖: %+v", image.FilingWork)
	}
	tickFiling(t, env, 11*time.Minute)
	if env.repo.images[imageID].FilingNextAt != nil {
		t.Fatal("到期后应暂停自动对账")
	}
	client.findErr, client.found = nil, "already-created"
	if _, err := env.svc.RefreshFilingImage(ctx, vhUser, imageID); err != nil {
		t.Fatal(err)
	}
	tickFiling(t, env, 0)
	if len(client.requests) != 1 || len(client.matches) != 2 || client.matches[1] != "AIGC:"+client.requests[0] {
		t.Fatalf("应按原提交名对账且只提交一次: %v, %v", client.requests, client.matches)
	}
	client.detail = provider.FilingAssetDetail{Status: provider.FilingAssetFailed, Code: "DownloadFailed", RequestID: "get"}
	tickFiling(t, env, 3*time.Second)
	result, err := env.svc.RefreshFilingImage(ctx, vhUser, imageID)
	if err != nil {
		t.Fatal(err)
	}
	image := result.Images[0]
	if image.Phase != model.FilingProcessingFailed || image.Diagnostic == nil || image.Diagnostic.Code != "DownloadFailed" || image.Diagnostic.RequestID != "get" {
		t.Fatalf("应回显方舟处理失败信息: %+v", image)
	}
}

func TestFilingRetriesOnlyConfirmedRejection(t *testing.T) {
	env := newVHEnv(t)
	client := &filingTestClient{vhClient: env.client}
	wireFilingTest(env, client)
	created, err := env.svc.Create(context.Background(), vhUser, "测试", 11)
	if err != nil {
		t.Fatal(err)
	}
	image := env.repo.images[uint64(created.Images[0].ID)]
	client.createErr = &provider.FilingError{HTTP: 429, Code: "Throttling", RequestID: "limited", Retry: true, Delay: 20 * time.Second}
	tickFiling(t, env, 0)
	tickFiling(t, env, 19*time.Second)
	if len(client.requests) != 1 || image.FilingPhase != model.FilingQueued {
		t.Fatal("限流后应等待 Retry-After")
	}
	client.createErr = &provider.FilingError{HTTP: 403, Code: "AccessDenied", RequestID: "denied"}
	tickFiling(t, env, 3*time.Second)
	tickFiling(t, env, time.Minute)
	if len(client.requests) != 2 || client.requests[0] != client.requests[1] || image.FilingPhase != model.FilingSubmissionFailed || image.FilingRequestID != "denied" {
		t.Fatalf("权限错误应直接失败并提供 RequestId: %v, %+v", client.requests, image.FilingWork)
	}
}

func TestFilingProcessingQueryBudgetCanResumeWithoutResubmitting(t *testing.T) {
	env := newVHEnv(t)
	client := &filingTestClient{vhClient: env.client}
	wireFilingTest(env, client)
	ctx := context.Background()
	created, err := env.svc.Create(ctx, vhUser, "查询预算", 11)
	if err != nil {
		t.Fatal(err)
	}
	imageID := uint64(created.Images[0].ID)
	tickFiling(t, env, 0)
	tickFiling(t, env, 3*time.Second)
	tickFiling(t, env, 11*time.Minute)
	image := env.repo.images[imageID]
	if image.FilingPhase != model.FilingProcessing || image.FilingNextAt != nil || image.ArkAssetID == "" {
		t.Fatalf("查询耗尽后应等待手动查询并保留方舟 ID: %+v", image)
	}
	if _, err := env.svc.RefreshFilingImage(ctx, vhUser, imageID); err != nil {
		t.Fatal(err)
	}
	client.detail = provider.FilingAssetDetail{Status: provider.FilingAssetActive}
	tickFiling(t, env, 0)
	if image.Status != model.FilingActive || len(client.requests) != 1 {
		t.Fatalf("手动恢复只能查询原提交: %+v, %v", image, client.requests)
	}
}
