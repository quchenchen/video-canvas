package handler

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
)

// AgentSuggestions 列出当前成员在当前协作代数的建议。
func (h *CanvasCollaborationHandler) AgentSuggestions(c *gin.Context) {
	canvas, ok := CanvasPathID(c)
	if !ok {
		return
	}
	var query struct {
		Epoch uint64 `form:"epoch" binding:"required"`
	}
	if !BindQuery(c, &query) {
		return
	}
	result, err := h.service.ListAgentSuggestions(c.Request.Context(), currentUserID(c), canvas, query.Epoch)
	collaborationReply(c, result, err)
}

// DecideAgentSuggestion 以用户已比较的版本处理一条建议。
func (h *CanvasCollaborationHandler) DecideAgentSuggestion(c *gin.Context) {
	canvas, ok := CanvasPathID(c)
	if !ok {
		return
	}
	var req model.CanvasAgentSuggestionDecision
	limitCollaborationRequest(c, 2048)
	if !BindJSON(c, &req) {
		return
	}
	result, err := h.service.DecideAgentSuggestion(c.Request.Context(), currentUserID(c), canvas, c.Param("suggestionId"), req)
	collaborationReply(c, result, err)
}
