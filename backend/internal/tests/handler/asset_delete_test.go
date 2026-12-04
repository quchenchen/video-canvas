package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	. "video-canvas/internal/handler"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/config"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

type assetDeleteHandlerRepo struct {
	*fakeAssetHandlerRepo
	deleted bool
}

func (r *assetDeleteHandlerRepo) DeleteOwned(_ context.Context, _, id uint64) error {
	if _, ok := r.rows[id]; !ok {
		return repository.ErrNotFound
	}
	r.deleted = true
	delete(r.rows, id)
	return nil
}

type assetDeleteHandlerRefs struct {
	rows []model.CanvasPayloadRow
}

func (r *assetDeleteHandlerRefs) CanvasesUsingAssetReferences(context.Context, uint64, []string) ([]model.CanvasPayloadRow, error) {
	return r.rows, nil
}

func TestAssetHandler_DeleteRequiresFreshConfirmationToken(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store, err := storage.NewLocal(config.LocalStorage{Dir: filepath.Join(t.TempDir(), "assets")})
	if err != nil {
		t.Fatal(err)
	}
	repo := &assetDeleteHandlerRepo{fakeAssetHandlerRepo: &fakeAssetHandlerRepo{rows: map[uint64]*model.Asset{
		7: {ID: 7, UserID: 1, Kind: "audio", Source: model.AssetSourceUpload, StorageID: 1, StorageKey: "u1/voice.mp3"},
	}}}
	if err := store.Put(context.Background(), "u1/voice.mp3", strings.NewReader("voice"), 5, "audio/mpeg"); err != nil {
		t.Fatal(err)
	}
	refs := &assetDeleteHandlerRefs{rows: []model.CanvasPayloadRow{{ID: 11, Title: "画布", Payload: []byte(`{"nodes":[{"id":"a","data":{"kind":"audio","label":"旁白","assetId":"7"}}]}`)}}}
	svc := service.NewAssetService(repo, handlerRegistry{h: &storage.Handle{ID: 1, Provider: storage.ProviderLocal, Storage: store}}, config.Storage{})
	svc.SetAssetReferences(refs)
	h := NewAssetHandler(svc)
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.GET("/assets/:id/references", h.References)
	r.DELETE("/assets/:id", h.Delete)
	r.POST("/assets/audio-availability", h.AudioAvailability)

	get := httptest.NewRecorder()
	r.ServeHTTP(get, httptest.NewRequest(http.MethodGet, "/assets/7/references", nil))
	if get.Code != http.StatusOK {
		t.Fatalf("引用查询状态码 %d：%s", get.Code, get.Body.String())
	}
	var getBody struct {
		Code int                          `json:"code"`
		Data model.AssetReferenceListView `json:"data"`
	}
	if err := json.Unmarshal(get.Body.Bytes(), &getBody); err != nil || getBody.Code != 0 || len(getBody.Data.Items) != 1 || getBody.Data.ConfirmationToken == "" {
		t.Fatalf("引用查询响应不对：%s err=%v", get.Body.String(), err)
	}

	callDelete := func(token string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodDelete, "/assets/7?confirmation_token="+token, nil))
		return w
	}
	for _, token := range []string{"", "stale-token"} {
		blocked := callDelete(token)
		if blocked.Code != http.StatusConflict {
			t.Fatalf("缺失或过期 token 应返回 409，得到 %d：%s", blocked.Code, blocked.Body.String())
		}
		var body struct {
			Code int                          `json:"code"`
			Data model.AssetReferenceListView `json:"data"`
		}
		if err := json.Unmarshal(blocked.Body.Bytes(), &body); err != nil || body.Code != errcode.ErrAssetDeleteConflict.Code || len(body.Data.Items) != 1 || body.Data.ConfirmationToken == "" {
			t.Fatalf("冲突响应需返回最新 items 和 token：%s err=%v", blocked.Body.String(), err)
		}
	}

	confirmed := callDelete(getBody.Data.ConfirmationToken)
	if confirmed.Code != http.StatusOK || !repo.deleted {
		t.Fatalf("最新 token 删除失败：%d deleted=%v %s", confirmed.Code, repo.deleted, confirmed.Body.String())
	}
}

func TestAssetHandler_AudioAvailability(t *testing.T) {
	gin.SetMode(gin.TestMode)
	repo := &fakeAssetHandlerRepo{rows: map[uint64]*model.Asset{
		1: {ID: 1, UserID: 1, Kind: "audio", Source: model.AssetSourceUpload},
		2: {ID: 2, UserID: 0, Kind: "audio", Source: model.AssetSourceOfficial},
		3: {ID: 3, UserID: 2, Kind: "audio", Source: model.AssetSourceUpload},
	}}
	svc := service.NewAssetService(repo, nil, config.Storage{})
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.POST("/assets/audio-availability", NewAssetHandler(svc).AudioAvailability)

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/assets/audio-availability", strings.NewReader(`{"asset_ids":[1,2,3,404]}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("查询可用性失败：%d %s", w.Code, w.Body.String())
	}
	var body struct {
		Code int `json:"code"`
		Data struct {
			UnavailableIDs []uint64 `json:"unavailable_ids"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Code != 0 || len(body.Data.UnavailableIDs) != 2 || body.Data.UnavailableIDs[0] != 3 || body.Data.UnavailableIDs[1] != 404 {
		t.Fatalf("可用性响应不应暴露素材归属：%s err=%v", w.Body.String(), err)
	}

	bad := httptest.NewRecorder()
	r.ServeHTTP(bad, httptest.NewRequest(http.MethodPost, "/assets/audio-availability", strings.NewReader(`{"asset_ids":[0]}`)))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("非法素材 ID 应返回 400，得到 %d：%s", bad.Code, bad.Body.String())
	}
}

func TestAssetHandler_DeleteInvalidID(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewAssetHandler(service.NewAssetService(nil, nil, config.Storage{}))
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.DELETE("/assets/:id", h.Delete)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodDelete, "/assets/nope", nil))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("非法 id 应返回 400，得到 %d", w.Code)
	}
	var body struct {
		Code int `json:"code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Code != errcode.ErrInvalidParams.Code {
		t.Fatalf("参数错误响应不对：%s", w.Body.String())
	}
}
