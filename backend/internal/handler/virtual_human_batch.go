package handler

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"

	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// ReplaceFailedFilingImage 用新素材替换备案失败的图片。
func (h *VirtualHumanHandler) ReplaceFailedFilingImage(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	var input model.AddVirtualHumanImageReq
	if !BindJSON(c, &input) {
		return
	}
	view, err := h.svc.ReplaceFailedFilingImage(c.Request.Context(), currentUserID(c), id, input.AssetID)
	respondFilingBatch(c, view, err)
}

// PreviewFilingBatch 检查归属、图片要求和容量。
func (h *VirtualHumanHandler) PreviewFilingBatch(c *gin.Context) {
	var input service.FilingBatchRequest
	if !BindJSON(c, &input) {
		return
	}
	view, err := h.svc.PreviewFilingBatch(c.Request.Context(), currentUserID(c), input)
	respondFilingBatch(c, view, err)
}

// SubmitFilingBatch 登记经用户确认的批次。
func (h *VirtualHumanHandler) SubmitFilingBatch(c *gin.Context) {
	var input service.FilingBatchRequest
	if !BindJSON(c, &input) {
		return
	}
	view, err := h.svc.SubmitFilingBatch(c.Request.Context(), currentUserID(c), input)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.Accepted(c, view)
}

// ListFilingBatches 按游标列出当前用户的备案记录。
func (h *VirtualHumanHandler) ListFilingBatches(c *gin.Context) {
	var before uint64
	if raw := c.Query("before"); raw != "" {
		var valid bool
		before, valid = idcodec.Decode(raw)
		if !valid {
			response.Fail(c, errcode.ErrInvalidParams)
			return
		}
	}
	view, err := h.svc.ListFilingBatchViews(c.Request.Context(), currentUserID(c), before, c.Query("status"))
	respondFilingBatch(c, view, err)
}

// FilingBatch 返回当前用户的批次和逐图详情。
func (h *VirtualHumanHandler) FilingBatch(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	view, err := h.svc.FilingBatch(c.Request.Context(), currentUserID(c), id)
	respondFilingBatch(c, view, err)
}

// ActOnFilingBatch 提交重试、查询或暂停状态变更。
func (h *VirtualHumanHandler) ActOnFilingBatch(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	view, err := h.svc.ActOnFilingBatch(c.Request.Context(), currentUserID(c), id, c.Param("action"))
	respondFilingBatch(c, view, err)
}

// ExportFilingBatch 返回批次的失败清单。
func (h *VirtualHumanHandler) ExportFilingBatch(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	view, err := h.svc.FilingBatch(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	respondFilingBatch(c, service.FilingBatchFailureReport(view), nil)
}

// AdminFilingBatch 根据用户提供的批次编号查看诊断。
func (h *VirtualHumanHandler) AdminFilingBatch(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	view, err := h.svc.AdminFilingBatch(c.Request.Context(), id)
	respondFilingBatch(c, view, err)
}

// AdminFilingChannelStats 返回各渠道的备案状态统计。
func (h *VirtualHumanHandler) AdminFilingChannelStats(c *gin.Context) {
	rows, err := h.svc.AdminFilingChannelStats(c.Request.Context())
	respondFilingBatch(c, rows, err)
}

func respondFilingBatch(c *gin.Context, data any, err error) {
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, data)
}
