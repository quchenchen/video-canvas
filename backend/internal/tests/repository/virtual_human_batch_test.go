package repository_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestFilingBatchPartialAndReplay(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	seed := &model.VirtualHuman{UserID: 1, Name: "已有"}
	if err := repo.CreateHumanWithImage(ctx, seed, filingBatchImage(11)); err != nil {
		t.Fatal(err)
	}
	input := model.FilingBatchWrite{UserID: 1, RequestKey: "request-1", RequestHash: "one", Mode: model.FilingBatchEach,
		Entries: []model.FilingBatchWriteItem{{AssetID: 11, Name: "重复", Image: filingBatchImage(11)}, {AssetID: 12, Name: "新增", Image: filingBatchImage(12)}},
	}
	first, err := repo.CommitFilingBatch(ctx, input)
	if err != nil || first.ID == 0 {
		t.Fatalf("保存批次: %v", err)
	}
	replayed, err := repo.CommitFilingBatch(ctx, input)
	if err != nil || replayed.ID != first.ID {
		t.Fatalf("重放应返回原批次: %+v, %v", replayed, err)
	}
	input.RequestHash = "two"
	if _, err = repo.CommitFilingBatch(ctx, input); !errors.Is(err, repository.ErrDuplicate) {
		t.Fatalf("相同请求键不得用于其他内容: %v", err)
	}
	rows, err := repo.ListFilingBatchItems(ctx, 1, first.ID)
	if err != nil || len(rows) != 2 || rows[0].ImageID != 0 || rows[1].ImageID == 0 {
		t.Fatalf("应持久化跳过项和入队项: %+v, %v", rows, err)
	}
	if _, err = repo.GetFilingBatch(ctx, 2, first.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("批次必须校验归属: %v", err)
	}
}

func TestFilingBatchAndSingleCompeteForLastSlot(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	human := &model.VirtualHuman{UserID: 1, Name: "仅剩一张"}
	if err := repo.CreateHumanWithImage(ctx, human, filingBatchImage(21)); err != nil {
		t.Fatal(err)
	}
	for assetID := uint64(22); assetID <= 24; assetID++ {
		image := filingBatchImage(assetID)
		image.HumanID = human.ID
		if err := repo.CreateImageInHuman(ctx, image); err != nil {
			t.Fatal(err)
		}
	}
	var race sync.WaitGroup
	race.Go(func() {
		image := filingBatchImage(25)
		image.HumanID = human.ID
		if err := repo.CreateImageInHuman(ctx, image); err != nil && !errors.Is(err, repository.ErrVirtualHumanCapacity) {
			t.Error(err)
		}
	})
	race.Go(func() {
		_, err := repo.CommitFilingBatch(ctx, model.FilingBatchWrite{UserID: 1, RequestKey: "race", RequestHash: "one", Mode: model.FilingBatchExisting, HumanID: human.ID,
			Entries: []model.FilingBatchWriteItem{{AssetID: 26, Image: filingBatchImage(26)}},
		})
		if err != nil {
			t.Error(err)
		}
	})
	race.Wait()
	images, err := repo.ListImagesByHuman(ctx, 1, human.ID)
	if err != nil || len(images) != model.MaxVirtualHumanImages {
		t.Fatalf("只能占用一个名额: %d, %v", len(images), err)
	}
}

func TestFilingBatchQueueFairnessAndPause(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	entries := make([]model.FilingBatchWriteItem, 0, model.MaxFilingBatchSize)
	for assetID := uint64(40); assetID < 60; assetID++ {
		entries = append(entries, model.FilingBatchWriteItem{AssetID: assetID, Name: "批量", Image: filingBatchImage(assetID)})
	}
	batch, err := repo.CommitFilingBatch(ctx, model.FilingBatchWrite{UserID: 1, RequestKey: "fairness", RequestHash: "one", Mode: model.FilingBatchEach, Entries: entries})
	if err != nil {
		t.Fatal(err)
	}
	single := filingBatchImage(60)
	if err := repo.CreateHumanWithImage(ctx, &model.VirtualHuman{UserID: 1, Name: "单张"}, single); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(time.Minute)
	due, err := repo.DueFilings(ctx, now, 2)
	if err != nil || len(due) != 2 || due[0].ID != single.ID || due[1].FilingBatchID != batch.ID {
		t.Fatalf("单张与批量应共享调度轮次: %+v, %v", due, err)
	}
	if err := repo.SetFilingBatchPaused(ctx, 1, batch.ID, true); err != nil {
		t.Fatal(err)
	}
	stale := due[1]
	stale.FilingPhase = model.FilingSending
	if saved, err := repo.SaveFiling(ctx, &stale, false); saved || err != nil {
		t.Fatalf("暂停后不得认领已经扫描的待发送图片: %t, %v", saved, err)
	}
	due, err = repo.DueFilings(ctx, now, 20)
	if err != nil || len(due) != 1 || due[0].ID != single.ID {
		t.Fatalf("仅批次待发送项暂停: %+v, %v", due, err)
	}
	if err := repo.SetFilingBatchPaused(ctx, 1, batch.ID, false); err != nil {
		t.Fatal(err)
	}
	assertFilingBatchResume(t, repo, batch.ID, stale, now)
}

func assertFilingBatchResume(t *testing.T, repo *repository.VirtualHumanRepository, batchID uint64, image model.VirtualHumanImage, now time.Time) {
	t.Helper()
	ctx := context.Background()
	image.FilingAttempts = 1
	if saved, err := repo.SaveFiling(ctx, &image, false); !saved || err != nil {
		t.Fatalf("恢复后应能继续提交: %t, %v", saved, err)
	}
	image.FilingPhase = model.FilingUncertain
	if saved, err := repo.SaveFiling(ctx, &image, false); !saved || err != nil {
		t.Fatalf("应能记录待确认: %t, %v", saved, err)
	}
	if err := repo.SetFilingBatchPaused(ctx, 1, batchID, true); err != nil {
		t.Fatal(err)
	}
	due, err := repo.DueFilings(ctx, now, 3)
	if err != nil || len(due) != 2 || due[1].ID != image.ID {
		t.Fatalf("暂停后仍应对账已发送图片: %+v, %v", due, err)
	}
	rows, err := repo.ListFilingBatchEvents(ctx, 1, batchID, false)
	if err != nil || len(rows) != model.MaxFilingBatchSize+2 || rows[0].Phase != model.FilingUncertain || rows[0].Attempt != 1 {
		t.Fatalf("批次尝试必须可恢复: %+v, %v", rows, err)
	}
}

func filingBatchRepository(t *testing.T) *repository.VirtualHumanRepository {
	t.Helper()
	return repository.NewVirtualHumanRepository(isolatedDB(t, &model.VirtualHuman{}, &model.VirtualHumanImage{}, &model.VirtualHumanImageFiling{},
		&model.FilingBatch{}, &model.FilingBatchItem{}, &model.FilingBatchEvent{}))
}

func filingBatchImage(assetID uint64) *model.VirtualHumanImage {
	now := time.Now()
	return &model.VirtualHumanImage{UserID: 1, AssetID: assetID, ChannelKey: "ark", Status: model.FilingPending,
		FilingWork: model.FilingWork{FilingNextAt: &now, FilingDetails: model.FilingDetails{FilingPhase: model.FilingQueued}}}
}

func TestFilingBatchHistoryFiltersBeforeLimit(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	attention, err := repo.CommitFilingBatch(ctx, model.FilingBatchWrite{UserID: 1, RequestKey: "attention", Mode: model.FilingBatchEach,
		Entries: []model.FilingBatchWriteItem{{AssetID: 81, Reason: "invalid_image"}}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = repo.CommitFilingBatch(ctx, model.FilingBatchWrite{UserID: 1, RequestKey: "running", Mode: model.FilingBatchEach,
		Entries: []model.FilingBatchWriteItem{{AssetID: 82, Image: filingBatchImage(82)}}})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := repo.ListFilingBatches(ctx, 1, 0, 1, "attention")
	if err != nil || len(rows) != 1 || rows[0].ID != attention.ID {
		t.Fatalf("筛选应先于分页: %+v, %v", rows, err)
	}
}

func TestFilingChannelStatsSeparatesTaskAndProviderTime(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	image := filingBatchImage(83)
	image.ChannelKey = "ark"
	if err := repo.CreateHumanWithImage(ctx, &model.VirtualHuman{UserID: 1, Name: "人物"}, image); err != nil {
		t.Fatal(err)
	}
	image.Status, image.FilingPhase, image.FilingCode = model.FilingFailed, model.FilingProcessingFailed, "BadImage"
	image.FilingProviderCalls = []model.FilingProviderCall{{Action: "GetAsset", DurationMS: 120}}
	if saved, err := repo.SaveFiling(ctx, image, false); err != nil || !saved {
		t.Fatalf("完成任务: %t, %v", saved, err)
	}
	rows, err := repo.FilingChannelStats(ctx)
	if err != nil || len(rows) != 1 {
		t.Fatalf("渠道统计: %+v, %v", rows, err)
	}
	row := rows[0]
	if row.Failed != 1 || row.CompletedTasks != 1 || row.ProviderCalls != 1 || row.AvgProviderMS != 120 || len(row.FailureReasons) != 1 || row.FailureReasons[0].Code != "BadImage" {
		t.Fatalf("应独立统计任务、请求和失败原因: %+v", row)
	}
}

func TestFilingBatchReplacingFailedImageKeepsHistory(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	image := filingBatchImage(71)
	batch, err := repo.CommitFilingBatch(ctx, model.FilingBatchWrite{UserID: 1, RequestKey: "replace", RequestHash: "one", Mode: model.FilingBatchEach,
		Entries: []model.FilingBatchWriteItem{{AssetID: 71, Name: "人物", Image: image}},
	})
	if err != nil {
		t.Fatal(err)
	}
	image.Status, image.FilingPhase = model.FilingFailed, model.FilingProcessingFailed
	if saved, err := repo.SaveFiling(ctx, image, false); !saved || err != nil {
		t.Fatalf("登记失败: %t, %v", saved, err)
	}
	image.AssetID, image.Status, image.FilingPhase = 72, model.FilingPending, model.FilingQueued
	if saved, err := repo.SaveFiling(ctx, image, true); !saved || err != nil {
		t.Fatalf("换图并入队: %t, %v", saved, err)
	}
	rows, err := repo.ListFilingBatchItems(ctx, 1, batch.ID)
	if err != nil || len(rows) != 1 || rows[0].AssetID != 72 || rows[0].ImageID != image.ID {
		t.Fatalf("原批次应跟踪替换后的图片: %+v, %v", rows, err)
	}
	got, err := repo.GetImage(ctx, 1, image.ID)
	if err != nil || got.AssetID != 72 || !strings.Contains(string(got.FilingHistory), `"source_asset": 71`) {
		t.Fatalf("换图应保留原素材记录: %+v, %v", got, err)
	}
}
