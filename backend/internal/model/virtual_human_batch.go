package model

import "time"

// 备案批次的图片归属方式和单次提交上限。
const (
	FilingBatchEach     = "each"
	FilingBatchNew      = "new"
	FilingBatchExisting = "existing"
	MaxFilingBatchSize  = 20
)

// FilingBatch 保存用户确认的提交批次和幂等键。
type FilingBatch struct {
	ID          uint64    `gorm:"primaryKey"`
	UserID      uint64    `gorm:"not null;uniqueIndex:uk_filing_batch_request,priority:1;index:idx_filing_batch_user,priority:1"`
	RequestKey  string    `gorm:"size:80;not null;uniqueIndex:uk_filing_batch_request,priority:2"`
	RequestHash string    `gorm:"size:64;not null"`
	Mode        string    `gorm:"size:16;not null"`
	Paused      bool      `gorm:"not null;default:false"`
	CreatedAt   time.Time `gorm:"not null;index:idx_filing_batch_user,priority:2,sort:desc"`
}

// FilingBatchItem 保存提交顺序以及每张图片的入队或跳过结果。
type FilingBatchItem struct {
	ID      uint64 `gorm:"primaryKey"`
	BatchID uint64 `gorm:"not null;index:idx_filing_batch_item_batch"`
	UserID  uint64 `gorm:"not null"`
	AssetID uint64 `gorm:"not null"`
	ImageID uint64 `gorm:"not null;default:0"`
	HumanID uint64 `gorm:"not null;default:0"`
	Name    string `gorm:"not null;default:''"`
	Reason  string `gorm:"not null;default:''"`
}

// FilingBatchEvent 独立保存每次尝试的脱敏状态变化。
type FilingBatchEvent struct {
	ID         uint64     `gorm:"primaryKey"`
	BatchID    uint64     `gorm:"not null;index:idx_filing_batch_event_image,priority:1"`
	UserID     uint64     `gorm:"not null"`
	ImageID    uint64     `gorm:"not null;index:idx_filing_batch_event_image,priority:2"`
	Channel    string     `gorm:"size:64;not null;default:''" json:"-"`
	Phase      string     `gorm:"not null" json:"phase"`
	Attempt    int        `gorm:"type:integer;not null;default:0" json:"attempt"`
	Code       string     `gorm:"not null;default:''" json:"code,omitempty"`
	RequestID  string     `gorm:"not null;default:''" json:"request_id,omitempty"`
	Message    string     `gorm:"not null;default:''" json:"message,omitempty"`
	Action     string     `gorm:"not null;default:''" json:"-"`
	DurationMS int64      `gorm:"not null;default:0" json:"-"`
	HTTPStatus int        `gorm:"type:integer;not null;default:0" json:"-"`
	NextAt     *time.Time `json:"next_at,omitempty"`
	CreatedAt  time.Time  `gorm:"not null;index:idx_filing_provider_call_time,where:action <> ''" json:"created_at"`
}

// FilingProviderCall 携带待持久化的脱敏方舟调用样本。
type FilingProviderCall struct {
	Action     string
	DurationMS int64
	Code       string
	RequestID  string
	HTTPStatus int
}

// FilingBatchWrite 携带经业务预检后需要持久化的批次。
type FilingBatchWrite struct {
	UserID      uint64
	RequestKey  string
	RequestHash string
	Mode        string
	HumanID     uint64
	Name        string
	Entries     []FilingBatchWriteItem
}

// FilingBatchWriteItem 携带一张可入队图片，或它被预检跳过的原因。
type FilingBatchWriteItem struct {
	AssetID uint64
	HumanID uint64
	Name    string
	Reason  string
	Image   *VirtualHumanImage
}

// FilingChannelStats 统计当前仍在真人库中的各渠道备案状态。
type FilingChannelStats struct {
	Channel        string               `json:"channel"`
	Pending        int                  `json:"pending"`
	Active         int                  `json:"active"`
	Failed         int                  `json:"failed"`
	CompletedTasks int                  `json:"completed_tasks"`
	AvgTaskMS      int64                `json:"avg_task_ms"`
	ProviderCalls  int                  `json:"provider_calls"`
	AvgProviderMS  int64                `json:"avg_provider_ms"`
	FailureReasons []FilingFailureCount `gorm:"-" json:"failure_reasons"`
}

// FilingFailureCount 表示当前失败图片中某个错误原因的数量。
type FilingFailureCount struct {
	Code  string `json:"code"`
	Count int    `json:"count"`
}
