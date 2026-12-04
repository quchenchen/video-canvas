package handler

import (
	"context"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// ProjectCreditUsageHandler serves project settlement summaries over HTTP.
type ProjectCreditUsageHandler struct {
	svc *service.ProjectCreditUsageService
}

// NewProjectCreditUsageHandler constructs the usage HTTP handler.
func NewProjectCreditUsageHandler(svc *service.ProjectCreditUsageService) *ProjectCreditUsageHandler {
	return &ProjectCreditUsageHandler{svc: svc}
}

// Canvas serves the settlement summary for one canvas.
func (h *ProjectCreditUsageHandler) Canvas(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	var query model.CanvasCreditUsageQuery
	if !BindQuery(c, &query) {
		return
	}
	getProjectCreditUsage(c, func(ctx context.Context, userID, id uint64) (*model.ProjectCreditUsage, error) {
		return h.svc.Canvas(ctx, userID, id, query.View == "personal")
	})
}

// Drama serves the settlement summary for an entire drama.
func (h *ProjectCreditUsageHandler) Drama(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	getProjectCreditUsage(c, h.svc.Drama)
}

func getProjectCreditUsage(c *gin.Context, lookup func(context.Context, uint64, uint64) (*model.ProjectCreditUsage, error)) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	usage, err := lookup(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, usage)
}
