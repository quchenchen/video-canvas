package model

// CanvasCreditUsageQuery selects a canvas total or the signed-in payer's share.
type CanvasCreditUsageQuery struct {
	View string `form:"view" binding:"omitempty,oneof=canvas personal" label:"积分统计口径"`
}

// ProjectCreditUsage is a read-only aggregation of actual settlements.
type ProjectCreditUsage struct {
	TotalCredits   int64                `json:"total_credits"`
	PartialHistory bool                 `json:"partial_history"`
	Categories     []ProjectCreditKind  `json:"categories"`
	Models         []ProjectCreditModel `json:"models"`
}

// ProjectCreditKind is the subtotal for one model category.
type ProjectCreditKind struct {
	Kind    string `json:"kind"`
	Credits int64  `json:"credits"`
}

// ProjectCreditModel is the subtotal for a model in a category.
type ProjectCreditModel struct {
	Kind        string `json:"kind"`
	ModelKey    string `json:"model_key"`
	ModelName   string `json:"model_name"`
	ModelVendor string `json:"model_vendor,omitempty"`
	Credits     int64  `json:"credits"`
}
