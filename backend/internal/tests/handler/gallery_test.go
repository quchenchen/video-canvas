package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
)

// 参考库只读接口：整库一次下发，条目里要带缩略图与原图两套地址。
// assets 传 nil —— Get 不碰素材服务，只有 Materialize 才用。
func TestGalleryGet(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	h := handler.NewGalleryHandler(nil)
	r.GET("/character-gallery/:slot", h.Get)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/character-gallery/costume", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 期望 200；body=%s", rec.Code, rec.Body.String())
	}

	var body struct {
		Data struct {
			Slot     string `json:"slot"`
			Total    int    `json:"total"`
			Revision string `json:"revision"`
			Items    []struct {
				ID    string `json:"id"`
				Name  string `json:"n"`
				Thumb string `json:"t"`
				Full  string `json:"o"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是预期结构：%v；body=%s", err, rec.Body.String())
	}
	if body.Data.Slot != "costume" || body.Data.Total != 3224 {
		t.Errorf("slot/total 不对：%q / %d", body.Data.Slot, body.Data.Total)
	}
	if len(body.Data.Items) != body.Data.Total {
		t.Errorf("items 数 = %d, total = %d", len(body.Data.Items), body.Data.Total)
	}
	if body.Data.Revision == "" {
		t.Error("revision 为空，前端无法做缓存")
	}
	first := body.Data.Items[0]
	if first.Thumb == "" || first.Full == "" {
		t.Errorf("首条缺缩略图或原图：%+v", first)
	}
}

// 不认识的库按 404 返回，不能 500（那是「库存在但坏了」的信号）。
func TestGalleryUnknownSlot(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	h := handler.NewGalleryHandler(nil)
	r.GET("/character-gallery/:slot", h.Get)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/character-gallery/dress", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("状态码 = %d, 期望 404；body=%s", rec.Code, rec.Body.String())
	}
}
