package repository_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

func TestFilingBatchKeepsChannelsIndependent(t *testing.T) {
	repo := filingBatchRepository(t)
	ctx := context.Background()
	input := model.FilingBatchWrite{
		UserID: 1, RequestKey: "two-channels", RequestHash: "test", Mode: model.FilingBatchEach,
	}
	image := filingBatchImage(51)
	otherChannel := *image
	otherChannel.ChannelKey = "byteplus"
	image.Filings = []model.VirtualHumanImage{*image, otherChannel}
	input.Entries = []model.FilingBatchWriteItem{{AssetID: 51, Name: "多渠道", Image: image}}
	batch, err := repo.CommitFilingBatch(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := repo.DueFilings(ctx, time.Now().Add(time.Minute), 5)
	if err != nil || len(jobs) != 2 || jobs[0].ID != jobs[1].ID || jobs[0].FilingID == jobs[1].FilingID {
		t.Fatalf("一张图片应产生两个独立的队列项：%+v %v", jobs, err)
	}
	for i := range jobs {
		job := &jobs[i]
		job.Status, job.ArkAssetID, job.FilingPhase, job.FilingNextAt = model.FilingActive, "asset-"+job.ChannelKey, "active", nil
		if saved, err := repo.SaveFiling(ctx, job, false); err != nil || !saved {
			t.Fatalf("保存 %s 备案结果：%v %v", job.ChannelKey, saved, err)
		}
	}
	resolver := service.NewFiledAssetResolver(repo)
	for _, channel := range []string{"ark", "byteplus"} {
		if uri, ok := resolver.FiledAssetURI(ctx, 1, 51, channel); !ok || uri != "asset://asset-"+channel {
			t.Fatalf("按 %s 生成时应读取该站点素材，实际：%s %v", channel, uri, ok)
		}
	}
	if _, ok := resolver.FiledAssetURI(ctx, 2, 51, "ark"); ok {
		t.Fatal("不得返回其他用户备案")
	}
	if _, ok := resolver.FiledAssetURI(ctx, 1, 51, "other"); ok {
		t.Fatal("不得回退到其他渠道的备案素材")
	}
	events, err := repo.ListFilingBatchEvents(ctx, 1, batch.ID, false)
	if err != nil || len(events) != 4 || events[0].Channel == events[1].Channel {
		t.Fatalf("同一批次应保留两个渠道独立的诊断：%+v %v", events, err)
	}
	if err := repo.AddImageFiling(ctx, &jobs[0]); !errors.Is(err, repository.ErrDuplicate) {
		t.Fatalf("同渠道重复登记应被拒绝：%v", err)
	}
}
