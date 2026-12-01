package model

import "encoding/json"

// CanvasCutExportReq 固定本次导出的节点和多轨时间线。
type CanvasCutExportReq struct {
	NodeID string          `json:"node_id" binding:"required,max=100"`
	Tracks json.RawMessage `json:"tracks" binding:"required"`
}

// CanvasCutExportStatus 返回队列状态及成功后入库的素材编号。
type CanvasCutExportStatus struct {
	Status  string `json:"status"`
	AssetID string `json:"asset_id,omitempty"`
}
