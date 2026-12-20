package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/sculta"
	"video-canvas/internal/service"
)

// ScultaAPI 仅提供可用性查询和已知预设的模型登记。
type ScultaAPI interface {
	Status(context.Context) sculta.Status
	Build(context.Context, uint64, string) (*service.ScultaView, error)
}

// ScultaHandler 提供登录用户的白模素材接口。
type ScultaHandler struct{ svc ScultaAPI }

// NewScultaHandler 创建预设建模接口。
func NewScultaHandler(svc ScultaAPI) *ScultaHandler { return &ScultaHandler{svc: svc} }

// Status 返回当前实例的可用状态和预设目录。
func (h *ScultaHandler) Status(c *gin.Context) {
	response.OK(c, h.svc.Status(c.Request.Context()))
}

// Build 严格限制请求为单个预设编号，素材归属来自登录态。
func (h *ScultaHandler) Build(c *gin.Context) {
	var req struct {
		PresetID string `json:"presetId"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 1024))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || req.PresetID == "" || !errors.Is(dec.Decode(new(any)), io.EOF) {
		response.Fail(c, errcode.ErrInvalidParams.WithMsg("请只提交一个 Sculta 预设编号"))
		return
	}
	v, err := h.svc.Build(c.Request.Context(), currentUserID(c), req.PresetID)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}
