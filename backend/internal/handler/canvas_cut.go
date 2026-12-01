package handler

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

type canvasCutSubmitter interface {
	Submit(context.Context, service.CanvasCutQueue, uint64, uint64, model.CanvasCutExportReq) (string, error)
}

// CanvasCutHandler 承接画布剪辑台的导出与进度查询。
type CanvasCutHandler struct {
	svc   canvasCutSubmitter
	queue service.CanvasCutQueue
}

// NewCanvasCutHandler 组装剪辑台导出入口。
func NewCanvasCutHandler(svc canvasCutSubmitter, queue service.CanvasCutQueue) *CanvasCutHandler {
	return &CanvasCutHandler{svc: svc, queue: queue}
}

// Export 提交时间线，后台生成视频素材。
func (h *CanvasCutHandler) Export(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
	var req model.CanvasCutExportReq
	if !BindJSON(c, &req) {
		return
	}
	job, err := h.svc.Submit(c.Request.Context(), h.queue, currentUserID(c), id, req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.Accepted(c, gin.H{"job_id": job})
}

// Status 查询本次导出及成功后的素材编号。
func (h *CanvasCutHandler) Status(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	job, err := h.queue.CutExportStatus(c.Request.Context(), currentUserID(c), id, c.Param("jobId"))
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, job)
}
