package repository_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	. "video-canvas/internal/repository"

	"gorm.io/datatypes"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
)

func TestAssetRepository_DeleteOwnedCleansLibraryAndAudioAvailabilityScopesUsers(t *testing.T) {
	db := isolatedDB(t, &model.Asset{}, &model.AssetLibraryItem{})
	r := NewAssetRepository(db)
	ctx := context.Background()

	create := func(user uint64, kind, source, key string) *model.Asset {
		t.Helper()
		asset := &model.Asset{UserID: user, Kind: kind, Source: source, StorageKey: key, MimeType: "audio/mpeg"}
		if err := r.Create(ctx, asset); err != nil {
			t.Fatal(err)
		}
		return asset
	}
	owned := create(4401, "audio", model.AssetSourceUpload, "u1/owned.mp3")
	generated := create(4401, "audio", model.AssetSourceGenerated, "g1/generated.mp3")
	official := create(0, "audio", model.AssetSourceOfficial, "o/official.mp3")
	foreign := create(4402, "audio", model.AssetSourceUpload, "u2/foreign.mp3")
	image := create(4401, "image", model.AssetSourceUpload, "u1/image.png")

	available, err := r.ListAudioAvailableForUser(ctx, 4401, []uint64{image.ID, foreign.ID, official.ID, owned.ID, generated.ID, 999999})
	if err != nil || !slices.Equal(available, []uint64{owned.ID, generated.ID, official.ID}) {
		t.Fatalf("只应返回本人和官方音频，按 ID 排序：%v %v", available, err)
	}
	for _, owner := range []uint64{4401, 4402} {
		if err := db.Create(&model.AssetLibraryItem{UserID: owner, AssetID: owned.ID}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := r.DeleteOwned(ctx, 4401, owned.ID); err != nil {
		t.Fatalf("删除上传音频失败：%v", err)
	}
	if _, err := r.GetByID(ctx, 4401, owned.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("素材行应被删除：%v", err)
	}
	var count int64
	if err := db.Model(&model.AssetLibraryItem{}).Where("asset_id = ?", owned.ID).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("同一事务应清理该素材所有库归属，剩余 %d：%v", count, err)
	}
}

func TestCanvasProjectRepository_CanvasesUsingAssetReferencesIncludesCurrentCollaborationGraph(t *testing.T) {
	db := isolatedDB(t, &model.CanvasProject{}, &model.CanvasCollaborationRecord{})
	r := NewCanvasProjectRepository(db)
	ctx := context.Background()
	owner, other := uint64(1001), uint64(1002)

	plain := model.CanvasProject{UserID: owner, Title: "普通画布", PayloadJSON: datatypes.JSON(`{"nodes":[{"id":"voice","data":{"kind":"character","character":{"voice":{"mode":"audio","assetId":"7"}}}}]}`)}
	active := model.CanvasProject{UserID: owner, Title: "协作画布", CollaborationActive: true, PayloadJSON: datatypes.JSON(`{"nodes":[],"edges":[]}`)}
	deleted := model.CanvasProject{UserID: owner, Title: "已删画布", PayloadJSON: datatypes.JSON(`{"nodes":[{"id":"voice","data":{"kind":"audio","assetId":"7"}}]}`)}
	foreign := model.CanvasProject{UserID: other, Title: "他人画布", PayloadJSON: plain.PayloadJSON}
	for _, row := range []*model.CanvasProject{&plain, &active, &deleted, &foreign} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&model.CanvasCollaborationRecord{CanvasID: active.ID, Kind: "node", RecordID: "voice", Ordinal: 0, Body: datatypes.JSON(`{"id":"voice","data":{"kind":"audio","label":"旁白","assetId":"7","params":{"audios":["7"]}}}`)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Delete(&deleted).Error; err != nil {
		t.Fatal(err)
	}

	rows, err := r.CanvasesUsingAssetReferences(ctx, owner, []string{"7"})
	if err != nil {
		t.Fatalf("查询引用失败：%v", err)
	}
	if len(rows) != 2 || rows[0].ID != plain.ID || rows[1].ID != active.ID {
		t.Fatalf("应扫描自有未删画布及 active collaboration 当前图：%+v", rows)
	}
	activePayload := rows[1].Payload
	if len(activePayload) == 0 || string(activePayload) == string(active.PayloadJSON) {
		t.Fatalf("协作画布应返回组装后的当前节点图：%s", activePayload)
	}
	uses, err := canvasdoc.AudioReferenceUses(activePayload, "7")
	if err != nil || len(uses) != 2 || uses[0].Type != "audio_node" || uses[1].Type != "audio_parameter" {
		t.Fatalf("活动协作图应同时识别直接音频节点和固定 audios 参数：%+v %v", uses, err)
	}
}

func TestCanvasProjectRepository_FindsCurrentAudioWhenMirroredAssetIsStale(t *testing.T) {
	db := isolatedDB(t, &model.CanvasProject{}, &model.CanvasCollaborationRecord{})
	repo := NewCanvasProjectRepository(db)
	canvas := model.CanvasProject{UserID: 3001, PayloadJSON: datatypes.JSON(`{"nodes":[
		{"id":"audio","data":{"kind":"audio","assetId":"6","activeOutputId":"selected","outputs":[
			{"id":"selected","assetId":7},{"id":"later","assetId":"6"}
		]}},
		{"id":"audio-legacy","data":{"kind":"audio","outputs":[
			{"id":"old","assetId":7},{"id":"new","assetId":"7"}
		]}}
	]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	rows, err := repo.CanvasesUsingAssetReferences(context.Background(), canvas.UserID, []string{"7"})
	if err != nil || len(rows) != 1 || rows[0].ID != canvas.ID {
		t.Fatalf("应找到通过 outputs 引用音色的画布：%+v %v", rows, err)
	}
	uses, err := canvasdoc.AudioReferenceUses(rows[0].Payload, "7")
	if err != nil || len(uses) != 2 || uses[0].NodeID != "audio" || uses[1].NodeID != "audio-legacy" {
		t.Fatalf("应识别选中版本和未记选中版本时的最后一版：%+v %v", uses, err)
	}
}

func TestCanvasProjectRepository_CanvasesByIDsHydratesFixedCollaborationReferences(t *testing.T) {
	db := isolatedDB(t, &model.CanvasProject{}, &model.CanvasCollaborationRecord{})
	r := NewCanvasProjectRepository(db)
	canvas := model.CanvasProject{UserID: 2001, Title: "协作画布", CollaborationActive: true, PayloadJSON: datatypes.JSON(`{"nodes":[],"edges":[]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	body := `{"id":"audio","data":{"kind":"audio","label":"固定旁白","params":{"audios":["7"]},"paramAssets":{"7":{"url":"/files/voice.mp3","mediaType":"audio"}}}}`
	if err := db.Create(&model.CanvasCollaborationRecord{CanvasID: canvas.ID, Kind: "node", RecordID: "audio", Ordinal: 0, Body: datatypes.JSON(body)}).Error; err != nil {
		t.Fatal(err)
	}

	rows, err := r.CanvasesByIDs(context.Background(), canvas.UserID, []uint64{canvas.ID})
	if err != nil || len(rows) != 1 {
		t.Fatalf("查询协作画布失败：%+v %v", rows, err)
	}
	if rows[0].Title != canvas.Title || !containsJSON(string(rows[0].Payload), `"audios":["7"]`) {
		t.Fatalf("当前协作固定引用未纳入快照：%s", rows[0].Payload)
	}
}

func TestDramaRepository_AudioSegmentReferencesUseLiveOwnedRecords(t *testing.T) {
	db := isolatedDB(t, &model.CanvasProject{}, &model.DramaProject{}, &model.DramaEpisode{}, &model.DramaSegment{})
	r := NewDramaRepository(db)
	ctx := context.Background()
	owner, other := uint64(3001), uint64(3002)

	canvas := model.CanvasProject{UserID: owner, Title: "资产画布", PayloadJSON: datatypes.JSON(`{"nodes":[]}`)}
	foreignCanvas := model.CanvasProject{UserID: other, Title: "他人画布", PayloadJSON: datatypes.JSON(`{"nodes":[]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&foreignCanvas).Error; err != nil {
		t.Fatal(err)
	}
	drama := model.DramaProject{UserID: owner, CanvasID: canvas.ID, Title: "我的短剧", SourceText: "原文", StyleKey: "cinematic"}
	foreignDrama := model.DramaProject{UserID: other, CanvasID: foreignCanvas.ID, Title: "他人短剧", SourceText: "原文", StyleKey: "cinematic"}
	if err := db.Create(&drama).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&foreignDrama).Error; err != nil {
		t.Fatal(err)
	}
	episode := model.DramaEpisode{UserID: owner, DramaID: drama.ID, No: 3}
	foreignEpisode := model.DramaEpisode{UserID: other, DramaID: foreignDrama.ID, No: 3}
	if err := db.Create(&episode).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&foreignEpisode).Error; err != nil {
		t.Fatal(err)
	}
	live := model.DramaSegment{UserID: owner, EpisodeID: episode.ID, Seq: 2, Prompt: `@[旁白](n_voice) 开始说话`}
	adapted := model.DramaSegment{UserID: owner, EpisodeID: episode.ID, Seq: 4, Prompt: "没有引用的原稿", Adaptations: datatypes.JSON(`{"h3":{"prompt":"[Shot 4] @[旁白](n_voice)"}}`)}
	plain := model.DramaSegment{UserID: owner, EpisodeID: episode.ID, Seq: 5, Prompt: "不含引用"}
	deleted := model.DramaSegment{UserID: owner, EpisodeID: episode.ID, Seq: 3, Prompt: `@[旁白](n_voice)`}
	foreign := model.DramaSegment{UserID: other, EpisodeID: foreignEpisode.ID, Seq: 0, Prompt: `@[旁白](n_voice)`}
	for _, row := range []*model.DramaSegment{&live, &adapted, &plain, &deleted, &foreign} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Delete(&deleted).Error; err != nil {
		t.Fatal(err)
	}

	rows, err := r.AudioSegmentReferences(ctx, owner)
	if err != nil {
		t.Fatalf("查询片段引用候选失败：%v", err)
	}
	if len(rows) != 2 || rows[0].CanvasID != canvas.ID || rows[0].CanvasTitle != canvas.Title || rows[0].EpisodeNo != 3 || rows[0].SegmentID != live.ID || rows[0].SegmentNo != 3 || rows[0].Prompt != live.Prompt ||
		rows[1].SegmentID != adapted.ID || !containsJSON(string(rows[1].Adaptations), `"h3"`) {
		t.Fatalf("只应返回真实存活的本人片段结构：%+v", rows)
	}
}

func containsJSON(raw, fragment string) bool {
	return len(raw) > 0 && len(fragment) > 0 && strings.Contains(raw, fragment)
}
