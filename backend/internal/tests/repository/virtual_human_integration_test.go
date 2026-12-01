package repository_test

import (
	"context"
	"errors"
	"testing"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

// 本文件测试真人库仓储：图片的唯一约束、每张图在每个渠道的备案记录、真人删除连带图片与备案，
// 以及按素材找出用到它的角色卡画布（jsonpath 粗筛）。

func TestVirtualHumanRepo_CreateDeleteAndDuplicate(t *testing.T) {
	db := isolatedDB(t, &model.VirtualHuman{}, &model.VirtualHumanImage{}, &model.VirtualHumanImageFiling{})
	repo := repository.NewVirtualHumanRepository(db)
	ctx := context.Background()

	h := &model.VirtualHuman{UserID: 1, Name: "迅哥儿"}
	img := &model.VirtualHumanImage{UserID: 1, AssetID: 11}
	filings := []model.VirtualHumanImageFiling{
		{UserID: 1, AssetID: 11, ChannelKey: "ark", Site: "cn-beijing", Status: model.FilingPending},
		{UserID: 1, AssetID: 11, ChannelKey: "byteplus", Site: "ap-southeast-1", Status: model.FilingPending},
	}
	if err := repo.CreateHumanWithImageAndFilings(ctx, h, img, filings); err != nil {
		t.Fatalf("CreateHumanWithImageAndFilings 失败：%v", err)
	}
	if h.ID == 0 || img.ID == 0 || img.HumanID != h.ID {
		t.Fatalf("ID 没回填：human=%d image=%d image.human=%d", h.ID, img.ID, img.HumanID)
	}
	for _, f := range filings {
		if f.ID == 0 || f.ImageID != img.ID {
			t.Fatalf("备案行没回填：%+v", f)
		}
	}

	// 两个渠道各一条，按 (用户, 素材, 渠道) 能单独取到
	rows, err := repo.ListFilingsByImage(ctx, 1, img.ID)
	if err != nil || len(rows) != 2 {
		t.Fatalf("备案记录 = %+v, %v", rows, err)
	}
	got, err := repo.GetFilingByAssetChannel(ctx, 1, 11, "byteplus")
	if err != nil || got.Site != "ap-southeast-1" {
		t.Fatalf("GetFilingByAssetChannel = %+v, %v", got, err)
	}
	// 同一张图在同一渠道只能有一条
	if err := repo.CreateFiling(ctx, &model.VirtualHumanImageFiling{UserID: 1, ImageID: img.ID, AssetID: 11, ChannelKey: "ark"}); !errors.Is(err, repository.ErrDuplicate) {
		t.Fatalf("重复渠道备案应返回 ErrDuplicate，得到 %v", err)
	}
	// 写回审核结果
	got.ArkAssetID, got.Status = "asset-1", model.FilingActive
	if err := repo.UpdateFiling(ctx, got); err != nil {
		t.Fatalf("UpdateFiling 失败：%v", err)
	}
	if again, _ := repo.GetFilingByAssetChannel(ctx, 1, 11, "byteplus"); again.ArkAssetID != "asset-1" || again.Status != model.FilingActive {
		t.Fatalf("写回没生效：%+v", again)
	}

	// 同一用户同一张素材不能再进真人库：新建真人时整体回滚，加到已有真人也一样
	if err := repo.CreateHumanWithImageAndFilings(ctx, &model.VirtualHuman{UserID: 1, Name: "重复"}, &model.VirtualHumanImage{UserID: 1, AssetID: 11}, nil); !errors.Is(err, repository.ErrDuplicate) {
		t.Fatalf("重复素材应返回 ErrDuplicate，得到 %v", err)
	}
	if n, _ := repo.CountHumans(ctx, 1); n != 1 {
		t.Fatalf("重复素材时真人应整体回滚，现有 %d 个", n)
	}
	if err := repo.CreateImageInHumanWithFilings(ctx, &model.VirtualHumanImage{UserID: 1, HumanID: h.ID, AssetID: 11}, nil); !errors.Is(err, repository.ErrDuplicate) {
		t.Fatalf("重复素材应返回 ErrDuplicate，得到 %v", err)
	}
	// 别的用户不能用别人的真人；不存在的真人返回 ErrNotFound
	if err := repo.CreateImageInHumanWithFilings(ctx, &model.VirtualHumanImage{UserID: 2, HumanID: h.ID, AssetID: 11}, nil); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("别人的真人应返回 ErrNotFound，得到 %v", err)
	}
	second := &model.VirtualHumanImage{UserID: 1, HumanID: h.ID, AssetID: 12, Sort: 1}
	secondFilings := []model.VirtualHumanImageFiling{{UserID: 1, AssetID: 12, ChannelKey: "ark", Status: model.FilingPending}}
	if err := repo.CreateImageInHumanWithFilings(ctx, second, secondFilings); err != nil {
		t.Fatalf("CreateImageInHumanWithFilings 失败：%v", err)
	}
	if secondFilings[0].ImageID != second.ID {
		t.Fatalf("加图的备案行没回填图片 ID：%+v", secondFilings[0])
	}

	gotImg, err := repo.GetImageByAsset(ctx, 1, 12)
	if err != nil || gotImg.ID != second.ID {
		t.Fatalf("GetImageByAsset = %+v, %v", gotImg, err)
	}
	if _, err := repo.GetImageByAsset(ctx, 2, 12); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("别人的素材应返回 ErrNotFound，得到 %v", err)
	}

	// 删除真人连带删掉它的图片与备案
	if err := repo.DeleteHuman(ctx, 2, h.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("删别人的真人应返回 ErrNotFound，得到 %v", err)
	}
	if err := repo.DeleteHuman(ctx, 1, h.ID); err != nil {
		t.Fatalf("DeleteHuman 失败：%v", err)
	}
	if imgs, _ := repo.ListImages(ctx, 1); len(imgs) != 0 {
		t.Fatalf("删除真人后还剩 %d 张图片", len(imgs))
	}
	if rows, _ := repo.ListFilings(ctx, 1); len(rows) != 0 {
		t.Fatalf("删除真人后还剩 %d 条备案", len(rows))
	}
}

func TestCanvasRepo_CanvasesUsingAssets(t *testing.T) {
	db := isolatedDB(t, &model.CanvasProject{})
	repo := repository.NewCanvasProjectRepository(db)
	ctx := context.Background()

	mk := func(userID uint64, title, payload string) *model.CanvasProject {
		p := &model.CanvasProject{UserID: userID, Title: title, PayloadJSON: datatypes.JSON(payload)}
		if err := repo.Create(ctx, p); err != nil {
			t.Fatalf("建画布失败：%v", err)
		}
		return p
	}
	mainHit := mk(1, "主图", `{"nodes":[{"id":"n1","data":{"kind":"character","assetId":"11","character":{"name":"迅哥儿","extras":[]}}}]}`)
	extraHit := mk(1, "补充图", `{"nodes":[{"id":"n2","data":{"kind":"character","assetId":"99","character":{"name":"闰土","extras":[{"assetId":"12","src":""}]}}}]}`)
	mk(1, "普通图片节点", `{"nodes":[{"id":"n3","data":{"kind":"image","assetId":"11"}}]}`)
	mk(1, "无关", `{"nodes":[{"id":"n4","data":{"kind":"character","assetId":"50","character":{"name":"母亲","extras":[]}}}]}`)
	mk(2, "别人的", `{"nodes":[{"id":"n5","data":{"kind":"character","assetId":"11","character":{"name":"x","extras":[]}}}]}`)
	deleted := mk(1, "已删除", `{"nodes":[{"id":"n6","data":{"kind":"character","assetId":"11","character":{"name":"y","extras":[]}}}]}`)
	if err := repo.Delete(ctx, 1, deleted.ID); err != nil {
		t.Fatalf("删画布失败：%v", err)
	}

	rows, err := repo.CanvasesUsingAssets(ctx, 1, []string{"11", "12"})
	if err != nil {
		t.Fatalf("CanvasesUsingAssets 失败：%v", err)
	}
	if len(rows) != 2 || rows[0].ID != mainHit.ID || rows[1].ID != extraHit.ID {
		t.Fatalf("应只命中「主图」和「补充图」两张画布，得到 %+v", rows)
	}
	if rows[0].Title != "主图" || len(rows[0].Payload) == 0 {
		t.Fatalf("应带回标题和画布内容，得到 %+v", rows[0])
	}
	if rows, _ := repo.CanvasesUsingAssets(ctx, 1, nil); len(rows) != 0 {
		t.Fatalf("没有素材时应返回空，得到 %d 条", len(rows))
	}
}
