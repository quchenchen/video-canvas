package model

import (
	"time"

	"gorm.io/datatypes"
)

// CanvasAgentSuggestion 保存小镜被拒绝、等待编辑者确认的字段改动。
type CanvasAgentSuggestion struct {
	ID             string         `gorm:"primaryKey;size:64"`
	Canvas         CanvasProject  `gorm:"foreignKey:CanvasID;references:ID;constraint:OnDelete:CASCADE"`
	CanvasID       uint64         `gorm:"not null;index:idx_canvas_agent_suggestion_scope,priority:1"`
	ActorID        uint64         `gorm:"not null;index:idx_canvas_agent_suggestion_scope,priority:2"`
	Epoch          uint64         `gorm:"not null;index:idx_canvas_agent_suggestion_scope,priority:3"`
	Changes        datatypes.JSON `gorm:"type:jsonb;not null"`
	Status         string         `gorm:"size:16;not null"`
	ResultRevision uint64         `gorm:"not null;default:0"`
	CreatedAt      time.Time      `gorm:"not null;index:idx_canvas_agent_suggestion_scope,priority:4;index:idx_canvas_agent_suggestion_created"`
}

// TableName 返回小镜协作建议表名。
func (CanvasAgentSuggestion) TableName() string { return "canvas_agent_suggestions" }

// CanvasAgentSuggestionDecision 约束一次应用或放弃请求。
type CanvasAgentSuggestionDecision struct {
	Epoch    uint64 `json:"epoch" binding:"required"`
	Revision uint64 `json:"revision" binding:"required"`
	Apply    *bool  `json:"apply" binding:"required"`
}
