package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/sculta"
	"video-canvas/internal/service"
)

type scultaEndpointFake struct {
	user   uint64
	preset string
}

func (f *scultaEndpointFake) Status(context.Context) sculta.Status {
	return sculta.Status{Available: true, Version: "test", Presets: sculta.Presets()}
}
func (f *scultaEndpointFake) Build(_ context.Context, uid uint64, preset string) (*service.ScultaView, error) {
	f.user, f.preset = uid, preset
	if preset != "room" {
		return nil, errcode.ErrScultaUnavailable
	}
	return &service.ScultaView{AssetID: "9007199254740993", Preview: "data:image/png;base64,ok", Name: "室内", Size: [3]float64{6, 3, 4}, URL: "/files/user/model.glb"}, nil
}
func TestScultaEndpoints(t *testing.T) {
	for _, tc := range []struct {
		name, body   string
		status, code int
		field        string
		called       bool
	}{
		{"能力查询", "", 200, 0, "presets", false},
		{"构建入库", `{"presetId":"room"}`, 200, 0, "assetId", true},
		{"无服务", `{"presetId":"doorway"}`, 503, 59001, "", true},
		{"缺预设", `{}`, 400, 10001, "", false},
		{"拒绝脚本", `{"presetId":"room","code":"do not execute"}`, 400, 10001, "", false},
		{"拒绝替换归属", `{"presetId":"room","userId":"9"}`, 400, 10001, "", false},
		{"拒绝多段输入", `{"presetId":"room"}{}`, 400, 10001, "", false},
		{"限制请求大小", `{"presetId":"room"}` + strings.Repeat(" ", 8192), 400, 10001, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := &scultaEndpointFake{}
			h := handler.NewScultaHandler(svc)
			r := gin.New()
			r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(42)) })
			r.GET("/assets/sculta/status", h.Status)
			r.POST("/assets/sculta/build", h.Build)
			req := httptest.NewRequest(http.MethodPost, "/assets/sculta/build", strings.NewReader(tc.body))
			if tc.body == "" {
				req = httptest.NewRequest(http.MethodGet, "/assets/sculta/status", nil)
			}
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			var got struct {
				Code int            `json:"code"`
				Data map[string]any `json:"data"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != tc.status || got.Code != tc.code {
				t.Fatalf("HTTP %d %s", w.Code, w.Body)
			}
			if tc.field != "" && got.Data[tc.field] == nil {
				t.Fatalf("缺少字段 %q", tc.field)
			}
			if tc.field == "assetId" && (got.Data["assetId"] != "9007199254740993" || got.Data["url"] == nil || got.Data["preview"] == nil) {
				t.Fatalf("模型 ID 或预览无效 %s", w.Body)
			}
			if tc.called != (svc.user == 42) || tc.called && svc.preset == "" {
				t.Fatalf("调用或归属错误 %+v", svc)
			}
		})
	}
}
