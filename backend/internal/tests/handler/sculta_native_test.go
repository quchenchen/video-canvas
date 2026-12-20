package handler_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/handler"
	"video-canvas/internal/sculta"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

// TestScultaNativeHTTP 用临时存储和真实模型进程验证 GLB 能按素材 ID 取回，且预览不占图片条目。
func TestScultaNativeHTTP(t *testing.T) {
	bin := os.Getenv("TEST_SCULTA_BIN")
	if bin == "" {
		t.Skip("未指定本机 Sculta")
	}
	env := newAssetTestEnv(t, 50<<20)
	reg := handlerRegistry{&storage.Handle{ID: 1, Provider: storage.ProviderLocal, Storage: env.store}}
	assets := service.NewAssetService(env.repo, reg, config.Storage{MaxUpload: 50 << 20, SignedTTL: time.Hour})
	svc := service.NewScultaService(sculta.New(bin), assets)
	h := handler.NewScultaHandler(svc)
	env.router.GET("/api/v1/assets/sculta/status", h.Status)
	env.router.POST("/api/v1/assets/sculta/build", h.Build)
	get := func(path string) string {
		w := httptest.NewRecorder()
		env.router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/assets/"+path, nil))
		if w.Code != 200 {
			t.Fatalf("查询失败 %d", w.Code)
		}
		return w.Body.String()
	}
	if status := get("sculta/status"); !strings.Contains(status, `"available":true`) || !strings.Contains(status, `"customAvailable":true`) {
		t.Fatal("缺少可用目录")
	}
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/assets/sculta/build", strings.NewReader(`{"presetId":"arch"}`))
	req.Header.Set("Content-Type", "application/json")
	env.router.ServeHTTP(w, req)
	var result struct {
		Data service.ScultaView `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != 200 {
		t.Fatalf("未生成白模 %d %v", w.Code, err)
	}
	v := result.Data
	id, err := strconv.ParseUint(v.AssetID, 10, 64)
	if err != nil || !strings.HasPrefix(v.Preview, "data:image/png;base64,") || v.Size[0] != 3 || len(env.repo.rows) != 1 {
		t.Fatal("模型 ID、尺寸、四视图或登记数不符")
	}
	a := env.repo.rows[id]
	if a == nil || a.UserID != 1 || !strings.Contains(get(v.AssetID), `"kind":"model3d"`) {
		t.Fatal("模型素材未归属当前用户")
	}
	f, err := env.store.Open(t.Context(), a.StorageKey)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	head := make([]byte, 4)
	if _, err := f.Read(head); err != nil || !bytes.Equal(head, []byte("glTF")) {
		t.Fatal("不能读取自包含模型")
	}
}
