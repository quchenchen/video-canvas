package service_test

import (
	"context"
	"errors"
	"testing"

	. "video-canvas/internal/service"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
)

type assetDeleteRepo struct {
	*fakeAssetRepo
	deleteErr error
	deleted   bool
}

func (r *assetDeleteRepo) DeleteOwned(_ context.Context, _, id uint64) error {
	if r.deleteErr != nil {
		return r.deleteErr
	}
	r.deleted = true
	delete(r.rows, id)
	return nil
}

type assetDeleteReferences struct {
	rows []model.CanvasPayloadRow
	err  error
}

func (r *assetDeleteReferences) CanvasesUsingAssetReferences(context.Context, uint64, []string) ([]model.CanvasPayloadRow, error) {
	return r.rows, r.err
}

func newAssetDeleteService(t *testing.T) (*AssetService, *assetDeleteRepo, *fakeAssetStore, *assetDeleteReferences) {
	t.Helper()
	repo := &assetDeleteRepo{fakeAssetRepo: newFakeAssetRepo()}
	store := newFakeAssetStore()
	asset := &model.Asset{ID: 7, UserID: 1, Kind: "audio", Source: model.AssetSourceUpload, StorageID: 1, StorageKey: "u1/voice.mp3"}
	repo.rows[asset.ID] = asset
	store.objects[asset.StorageKey] = []byte("voice")
	refs := &assetDeleteReferences{}
	svc := NewAssetService(repo, newFakeRegistry(1, objectHandle(1, store, 0)), config.Storage{})
	svc.SetAssetReferences(refs)
	return svc, repo, store, refs
}

func TestAssetService_References(t *testing.T) {
	svc, repo, _, refs := newAssetDeleteService(t)
	refs.rows = []model.CanvasPayloadRow{{ID: 11, Title: "短剧画布", Payload: []byte(`{"nodes":[{"id":"role","data":{"kind":"character","character":{"name":"林夏","voice":{"mode":"audio","assetId":"7"}}}}]}`)}}

	first, err := svc.References(context.Background(), 1, 7)
	if err != nil {
		t.Fatalf("查询引用失败：%v", err)
	}
	second, err := svc.References(context.Background(), 1, 7)
	if err != nil {
		t.Fatalf("再次查询引用失败：%v", err)
	}
	if len(first.Items) != 1 || first.Items[0].Type != "character_voice" || first.Items[0].NodeName != "林夏" || first.ConfirmationToken == "" {
		t.Fatalf("引用结果或确认令牌不对：%+v", first)
	}
	if first.ConfirmationToken != second.ConfirmationToken {
		t.Fatalf("稳定快照应得到相同 token：%q != %q", first.ConfirmationToken, second.ConfirmationToken)
	}
	repo.rows[20] = &model.Asset{ID: 20, UserID: 0, Kind: "audio", Source: model.AssetSourceOfficial}
	refs.rows = []model.CanvasPayloadRow{{ID: 11, Title: "短剧画布", Payload: []byte(`{"nodes":[{"id":"voice","data":{"kind":"audio","label":"旁白","assetId":"20"}}]}`)}}
	otherUser, err := svc.References(context.Background(), 2, 20)
	firstUser, firstErr := svc.References(context.Background(), 1, 20)
	if err != nil || firstErr != nil || firstUser.ConfirmationToken == otherUser.ConfirmationToken {
		t.Fatalf("确认令牌必须绑定用户：user1=%+v user2=%+v errors=%v/%v", firstUser, otherUser, firstErr, err)
	}
}

func TestAssetService_DeleteRequiresLatestReferenceToken(t *testing.T) {
	ctx := context.Background()
	svc, repo, store, refs := newAssetDeleteService(t)
	refs.rows = []model.CanvasPayloadRow{{ID: 11, Title: "画布", Payload: []byte(`{"nodes":[{"id":"audio","data":{"kind":"audio","label":"旁白","assetId":"7"}}]}`)}}

	if err := svc.Delete(ctx, 1, 7, ""); !hasAssetError(err, errcode.ErrAssetDeleteConflict.Code) {
		t.Fatalf("有引用且缺少 token 应返回 40016，得到 %v", err)
	}
	stale, err := svc.References(ctx, 1, 7)
	if err != nil {
		t.Fatal(err)
	}
	refs.rows[0].Title = "已改名的画布"
	if err := svc.Delete(ctx, 1, 7, stale.ConfirmationToken); !hasAssetError(err, errcode.ErrAssetDeleteConflict.Code) {
		t.Fatalf("引用快照变化后旧 token 应冲突，得到 %v", err)
	}
	latest, err := svc.References(ctx, 1, 7)
	if err != nil {
		t.Fatal(err)
	}
	if latest.ConfirmationToken == stale.ConfirmationToken {
		t.Fatal("引用内容变化后 token 应变化")
	}
	if err := svc.Delete(ctx, 1, 7, latest.ConfirmationToken); err != nil || !repo.deleted {
		t.Fatalf("使用最新 token 删除失败：err=%v deleted=%v", err, repo.deleted)
	}
	if _, ok := store.objects["u1/voice.mp3"]; ok {
		t.Fatal("删除成功后对象仍存在")
	}
}

func TestAssetService_DeleteRetryAfterStorageFailure(t *testing.T) {
	ctx := context.Background()
	svc, repo, store, _ := newAssetDeleteService(t)
	store.delErr = errors.New("storage unavailable")
	if err := svc.Delete(ctx, 1, 7, ""); !hasAssetError(err, errcode.ErrAssetDeleteFailed.Code) {
		t.Fatalf("存储失败应返回素材删除失败，得到 %v", err)
	}
	if repo.deleted {
		t.Fatal("存储失败时不能删除数据库行")
	}
	store.delErr = nil
	if err := svc.Delete(ctx, 1, 7, ""); err != nil || !repo.deleted {
		t.Fatalf("清除存储错误后应能重试删除：err=%v deleted=%v", err, repo.deleted)
	}
}

func TestAssetService_ReferencesIncludesOfficialButDeleteDoesNot(t *testing.T) {
	svc, repo, _, refs := newAssetDeleteService(t)
	repo.rows[20] = &model.Asset{ID: 20, UserID: 0, Kind: "audio", Source: model.AssetSourceOfficial, PublicURL: "https://example.test/voice.mp3"}
	refs.rows = []model.CanvasPayloadRow{{ID: 11, Title: "画布", Payload: []byte(`{"nodes":[{"id":"audio","data":{"kind":"audio","label":"官方旁白","assetId":"20"}}]}`)}}

	result, err := svc.References(context.Background(), 1, 20)
	if err != nil || len(result.Items) != 1 || result.ConfirmationToken == "" {
		t.Fatalf("官方音色应可查引用：%+v %v", result, err)
	}
	if err := svc.Delete(context.Background(), 1, 20, result.ConfirmationToken); !hasAssetError(err, errcode.ErrAssetNotFound.Code) {
		t.Fatalf("官方音色不可删除，得到 %v", err)
	}
}

func hasAssetError(err error, code int) bool {
	var business *errcode.Error
	return errors.As(err, &business) && business.Code == code
}

func TestAssetService_AudioAvailability(t *testing.T) {
	repo := newFakeAssetRepo()
	repo.rows[1] = &model.Asset{ID: 1, UserID: 5, Kind: "audio", Source: model.AssetSourceUpload}
	repo.rows[2] = &model.Asset{ID: 2, UserID: 0, Kind: "audio", Source: model.AssetSourceOfficial}
	repo.rows[3] = &model.Asset{ID: 3, UserID: 6, Kind: "audio", Source: model.AssetSourceUpload}
	repo.rows[4] = &model.Asset{ID: 4, UserID: 5, Kind: "image", Source: model.AssetSourceUpload}
	repo.rows[5] = &model.Asset{ID: 5, UserID: 5, Kind: "audio", Source: model.AssetSourceGenerated}
	svc := NewAssetService(repo, nil, config.Storage{})

	result, err := svc.AudioAvailability(context.Background(), 5, []uint64{1, 2, 5, 3, 4, 404, 1})
	if err != nil {
		t.Fatalf("查询可用性失败：%v", err)
	}
	if len(result.UnavailableIDs) != 3 || result.UnavailableIDs[0] != 3 || result.UnavailableIDs[1] != 4 || result.UnavailableIDs[2] != 404 {
		t.Fatalf("只应返回他人、非音频和缺失素材，得到 %+v", result)
	}
	if _, err := svc.AudioAvailability(context.Background(), 5, make([]uint64, MaxAudioAvailabilityIDs+1)); !hasAssetError(err, errcode.ErrInvalidParams.Code) {
		t.Fatalf("超过上限应返回参数错误，得到 %v", err)
	}
}

func TestAssetService_DramaSegmentAudioReferences(t *testing.T) {
	svc, _, _, refs := newAssetDeleteService(t)
	refs.rows = []model.CanvasPayloadRow{{ID: 11, Title: "短剧画布", Payload: []byte(`{"nodes":[{"id":"n_voice","data":{"kind":"audio","label":"旁白音色","assetId":"7"}}]}`)}}
	segments := &assetDeleteDramaReferences{rows: []model.DramaSegmentReferenceRow{{
		CanvasID: 11, CanvasTitle: "短剧画布", EpisodeNo: 2, SegmentID: 91, SegmentNo: 4,
		Prompt:      `0-2秒 @[旁白](n_voice)，[Shot 2] 3-5秒再次使用 @[旁白](n_voice)`,
		Adaptations: []byte(`{"h3":{"prompt":"integrated_multimodal_description: [Shot 1] @[旁白](n_voice)"}}`),
	}}}
	svc.SetDramaAssetReferences(segments, assetDeleteDramaCanvases{rows: []model.CanvasPayloadRow{{
		ID: 11, Title: "短剧画布", Payload: []byte(`{"nodes":[{"id":"n_voice","data":{"kind":"audio","label":"旁白音色","assetId":"7"}}]}`),
	}}})

	result, err := svc.References(context.Background(), 1, 7)
	if err != nil {
		t.Fatalf("查询片段引用失败：%v", err)
	}
	if len(result.Items) != 4 || result.Items[0].Type != "audio_node" {
		t.Fatalf("应包含音频节点本身及原稿/适配稿的全部引用，得到 %+v", result.Items)
	}
	want := []struct {
		source, format string
		shot           int
	}{
		{"segment_prompt", "seedance", 0},
		{"segment_adaptation", "h3", 1},
		{"segment_prompt", "seedance", 2},
	}
	for i, item := range result.Items[1:] {
		if item.Type != "drama_segment_audio" || item.CanvasID != idcodec.Encode(11) || item.CanvasTitle != "短剧画布" || item.NodeID != "n_voice" || item.NodeName != "旁白音色" ||
			item.EpisodeNo != 2 || item.SegmentID == "" || item.SegmentNo != 4 || item.PromptSource != want[i].source || item.PromptFormat != want[i].format || item.ShotNo != want[i].shot {
			t.Fatalf("第 %d 处片段引用不符合真实定位结构：%+v", i, item)
		}
	}
}

type assetDeleteDramaReferences struct {
	rows []model.DramaSegmentReferenceRow
	err  error
}

func (r *assetDeleteDramaReferences) AudioSegmentReferences(context.Context, uint64) ([]model.DramaSegmentReferenceRow, error) {
	return r.rows, r.err
}

type assetDeleteDramaCanvases struct {
	rows []model.CanvasPayloadRow
	err  error
}

func (r assetDeleteDramaCanvases) CanvasesByIDs(context.Context, uint64, []uint64) ([]model.CanvasPayloadRow, error) {
	return r.rows, r.err
}

func TestAssetService_DeleteInvalidatesRedirectCache(t *testing.T) {
	svc, repo, store, _ := newAssetDeleteService(t)
	refs, err := svc.References(context.Background(), 1, 7)
	if err != nil || refs.Items == nil || len(refs.Items) != 0 || refs.ConfirmationToken == "" {
		t.Fatalf("无引用时也应返回非 nil items 和 token：%+v %v", refs, err)
	}
	if _, err := svc.ResolveFile(context.Background(), "u1/voice.mp3"); err != nil {
		t.Fatal(err)
	}
	if store.urlCalls != 1 {
		t.Fatalf("首次 /files 应签名一次，得到 %d", store.urlCalls)
	}
	if err := svc.Delete(context.Background(), 1, 7, ""); err != nil {
		t.Fatal(err)
	}
	asset := &model.Asset{ID: 7, UserID: 1, Kind: "audio", Source: model.AssetSourceUpload, StorageID: 1, StorageKey: "u1/voice.mp3"}
	repo.rows[7] = asset
	store.objects[asset.StorageKey] = []byte("voice")
	if _, err := svc.ResolveFile(context.Background(), asset.StorageKey); err != nil {
		t.Fatal(err)
	}
	if store.urlCalls != 2 {
		t.Fatalf("删除并重新登记同 key 后应重新签名，得到 %d 次", store.urlCalls)
	}
}

func TestAssetService_DeleteRejectsNonOwnedOrNonAudio(t *testing.T) {
	svc, repo, _, _ := newAssetDeleteService(t)
	repo.rows[8] = &model.Asset{ID: 8, UserID: 2, Kind: "audio", Source: model.AssetSourceUpload}
	repo.rows[9] = &model.Asset{ID: 9, UserID: 1, Kind: "image", Source: model.AssetSourceUpload}
	for _, id := range []uint64{8, 9, 100} {
		if err := svc.Delete(context.Background(), 1, id, ""); !hasAssetError(err, errcode.ErrAssetNotFound.Code) {
			t.Fatalf("素材 %d 应返回不存在，得到 %v", id, err)
		}
	}
}

func TestAssetService_DeleteDatabaseFailureKeepsRetryableRow(t *testing.T) {
	svc, repo, store, _ := newAssetDeleteService(t)
	repo.deleteErr = errors.New("db unavailable")
	if err := svc.Delete(context.Background(), 1, 7, ""); err == nil || repo.deleted {
		t.Fatalf("数据库失败应保留素材行供安全重试：err=%v deleted=%v", err, repo.deleted)
	}
	if len(store.deleted) != 1 {
		t.Fatalf("对象应先删除一次再删数据库行：%v", store.deleted)
	}
	repo.deleteErr = nil
	if err := svc.Delete(context.Background(), 1, 7, ""); err != nil || !repo.deleted {
		t.Fatalf("数据库故障恢复后应可重试并删除素材行：err=%v deleted=%v", err, repo.deleted)
	}
	if len(store.deleted) != 2 {
		t.Fatalf("重试应按幂等语义再次删除对象：%v", store.deleted)
	}
}
