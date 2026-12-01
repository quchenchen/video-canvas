package model

import (
	"time"

	"video-canvas/internal/pkg/idcodec" //nolint:depguard // 对外 id 用十六进制串，与资产库一致
)

// VirtualHuman 真人库里的一个真人：名字 + 若干张图片（VirtualHumanImage）。
// 真人只能在个人资产库里创建和移除；其他地方（角色卡）只引用它的图片，不引用真人本身。
type VirtualHuman struct {
	ID        uint64    `gorm:"primaryKey" json:"id"`                                  // 真人 ID
	UserID    uint64    `gorm:"not null;index:idx_virtual_humans_user" json:"user_id"` // 所属用户
	Name      string    `gorm:"size:30;not null" json:"name"`                          // 名称，1–30 字
	CreatedAt time.Time `json:"created_at"`                                            // 创建时间
	UpdatedAt time.Time `json:"updated_at"`                                            // 更新时间
}

// TableName 表名。
func (VirtualHuman) TableName() string { return "virtual_humans" }

// VirtualHumanImage 真人的一张图片，每张图在每个启用的备案渠道上各有一条 VirtualHumanImageFiling。
// 图片就是个人资产库里的素材（assets 行），不复制文件；同一张素材在一个用户的真人库里最多出现一次。
// 生成时插件执行器按 (用户, 素材, 任务所走的渠道) 查备案表：该渠道上备案可用才把素材换成 asset://。
type VirtualHumanImage struct {
	ID      uint64 `gorm:"primaryKey" json:"id"`                                                               // 图片 ID
	UserID  uint64 `gorm:"not null;uniqueIndex:uk_virtual_human_images_user_asset,priority:1" json:"user_id"`  // 所属用户
	HumanID uint64 `gorm:"not null;index:idx_virtual_human_images_human" json:"human_id"`                      // 所属真人
	AssetID uint64 `gorm:"not null;uniqueIndex:uk_virtual_human_images_user_asset,priority:2" json:"asset_id"` // 素材 ID（assets.id）
	Sort    int    `gorm:"not null;default:0" json:"sort"`                                                     // 顺序，越小越靠前；第一张是封面

	// 以下四列是单渠道备案时代的遗留列，0094 起备案记录在 virtual_human_image_filings，代码不再读写；
	// 按“先加后删”的迁移规则保留一版，回滚到上一版代码时还能读到当时的备案结果。
	LegacyChannelKey string `gorm:"column:channel_key;size:64;not null;default:''" json:"-"`
	LegacyArkAssetID string `gorm:"column:ark_asset_id;size:128;not null;default:''" json:"-"`
	LegacyStatus     string `gorm:"column:status;size:16;not null;default:'pending'" json:"-"`
	LegacyError      string `gorm:"column:error;size:500;not null;default:''" json:"-"`

	CreatedAt time.Time `json:"created_at"` // 创建时间
	UpdatedAt time.Time `json:"updated_at"` // 更新时间
}

// TableName 表名。
func (VirtualHumanImage) TableName() string { return "virtual_human_images" }

// VirtualHumanImageFiling 是一张图片在一个备案渠道上的备案记录。
// 同一张图可以同时在方舟国内站与 BytePlus 国际站备案：两个渠道的素材只在各自账号下有效，
// 生成时按任务实际走的渠道取对应的素材 ID，才能让两条渠道上的模型都用上虚拟人像库。
type VirtualHumanImageFiling struct {
	ID      uint64 `gorm:"primaryKey" json:"id"`                                                                                                                              // 备案 ID
	UserID  uint64 `gorm:"not null;uniqueIndex:uk_virtual_human_filings_user_asset_channel,priority:1;index:idx_virtual_human_filings_user_status,priority:1" json:"user_id"` // 所属用户
	ImageID uint64 `gorm:"not null;index:idx_virtual_human_filings_image" json:"image_id"`                                                                                    // 所属图片（virtual_human_images.id）
	AssetID uint64 `gorm:"not null;uniqueIndex:uk_virtual_human_filings_user_asset_channel,priority:2" json:"asset_id"`                                                       // 素材 ID，生成时按它直接查
	// ChannelKey 是备案渠道（ai_channels.key）；渠道删掉后记录仍在，只是拿不到凭证
	ChannelKey string `gorm:"size:64;not null;uniqueIndex:uk_virtual_human_filings_user_asset_channel,priority:3;index:idx_virtual_human_filings_user_status,priority:2" json:"channel_key"`
	// Site 是提交时的站点快照：cn-beijing（方舟国内站）/ ap-southeast-1（BytePlus 国际站）
	Site       string    `gorm:"size:32;not null;default:''" json:"site"`
	ArkAssetID string    `gorm:"size:128;not null;default:''" json:"-"`                                                                   // 方舟素材 ID，生成时拼成 asset://<id>
	Status     string    `gorm:"size:16;not null;default:'pending';index:idx_virtual_human_filings_user_status,priority:3" json:"status"` // 备案状态：pending / active / failed
	Error      string    `gorm:"size:500;not null;default:''" json:"error"`                                                               // 备案失败的原因（给用户看的那句）
	CreatedAt  time.Time `json:"created_at"`                                                                                              // 创建时间
	UpdatedAt  time.Time `json:"updated_at"`                                                                                              // 更新时间
}

// TableName 表名。
func (VirtualHumanImageFiling) TableName() string { return "virtual_human_image_filings" }

// 真人图片的备案状态。
const (
	FilingPending = "pending" // 已提交方舟，等待审核
	FilingActive  = "active"  // 方舟审核通过，可以用 asset:// 引用
	FilingFailed  = "failed"  // 提交失败或审核未通过
)

// 真人库的上限与长度规则。
const (
	MaxVirtualHumanImages  = 5   // 每个真人最多几张图，和角色卡一致（1 张主图 + 4 张补充图）
	MaxVirtualHumanNameLen = 30  // 名称最多多少个字
	MaxVirtualHumans       = 200 // 每个用户最多几个真人（防滥用）
	MaxBatchEnrollItems    = 20  // 一次批量加入最多几张图（与素材选择器上限一致）
)

// VirtualHumanFilingView 是图片在一个渠道上的备案结果。
type VirtualHumanFilingView struct {
	ChannelKey  string `json:"channel_key"`  // 备案渠道 key
	ChannelName string `json:"channel_name"` // 渠道显示名，渠道已删除时为空
	Site        string `json:"site"`         // 站点：cn-beijing / ap-southeast-1
	SiteLabel   string `json:"site_label"`   // 站点短标签：方舟 / BytePlus
	Status      string `json:"status"`       // 备案状态：pending / active / failed
	Error       string `json:"error"`        // 备案失败的原因
}

// VirtualHumanImageView 返回给前端的真人图片。
type VirtualHumanImageView struct {
	ID      idcodec.ID               `json:"id"`      // 图片 ID（十六进制串）
	Asset   *AssetView               `json:"asset"`   // 素材；素材已被删除时为 null
	Status  string                   `json:"status"`  // 整体状态：有渠道可用是 active，否则有备案中的是 pending，否则 failed
	Error   string                   `json:"error"`   // 失败原因（取第一条失败的）
	Filings []VirtualHumanFilingView `json:"filings"` // 各渠道的备案记录；新启用的渠道还没提交时这里没有它
}

// VirtualHumanView 返回给前端的真人。
type VirtualHumanView struct {
	ID        idcodec.ID              `json:"id"`         // 真人 ID（十六进制串）
	Name      string                  `json:"name"`       // 名称
	Status    string                  `json:"status"`     // 整体状态：有一张可用就是 active，否则有备案中的是 pending，否则 failed
	Images    []VirtualHumanImageView `json:"images"`     // 图片，第一张是封面
	CreatedAt time.Time               `json:"created_at"` // 创建时间
}

// FilingChannelView 是当前可备案的一个渠道（启用了虚拟人像库且凭证齐全）。
type FilingChannelView struct {
	Key       string `json:"key"`        // 渠道 key
	Name      string `json:"name"`       // 渠道显示名
	Site      string `json:"site"`       // 站点：cn-beijing / ap-southeast-1
	SiteLabel string `json:"site_label"` // 站点短标签：方舟 / BytePlus
}

// VirtualHumanListView 是真人列表（不分页，每用户最多 200 个）。
type VirtualHumanListView struct {
	Items       []VirtualHumanView  `json:"items"`        // 全部真人，新建的在前
	FilingReady bool                `json:"filing_ready"` // 是否至少有一个渠道配好了虚拟人像库；没配好时不能加入新图片
	Channels    []FilingChannelView `json:"channels"`     // 当前可备案的渠道，前端据此显示“方舟 / BytePlus”和未提交的渠道
}

// VirtualHumanRefView 是真人图片被角色卡使用的一处。
type VirtualHumanRefView struct {
	ImageID     idcodec.ID `json:"image_id"`     // 被使用的图片
	CanvasID    idcodec.ID `json:"canvas_id"`    // 所在画布
	CanvasTitle string     `json:"canvas_title"` // 画布标题
	NodeID      string     `json:"node_id"`      // 角色卡节点 id
	NodeName    string     `json:"node_name"`    // 角色名
}

// VirtualHumanRefListView 是真人图片被使用的全部位置。
type VirtualHumanRefListView struct {
	Items []VirtualHumanRefView `json:"items"` // 按画布、节点排列
}

// CreateVirtualHumanReq 新建真人：名称 + 第一张图片。名称的长度与空白校验在服务里做。
type CreateVirtualHumanReq struct {
	Name     string   `json:"name" label:"名称"`                              // 名称
	AssetID  uint64   `json:"asset_id" binding:"required,min=1" label:"素材"` // 第一张图片的素材 ID
	Channels []string `json:"channels" label:"备案渠道"`                        // 只备案到这些渠道；留空为全部启用渠道
}

// RenameVirtualHumanReq 修改真人名称。
type RenameVirtualHumanReq struct {
	Name string `json:"name" label:"名称"` // 新名称
}

// AddVirtualHumanImageReq 给真人加一张图片。
type AddVirtualHumanImageReq struct {
	AssetID  uint64   `json:"asset_id" binding:"required,min=1" label:"素材"` // 素材 ID
	Channels []string `json:"channels" label:"备案渠道"`                        // 只备案到这些渠道；留空为全部启用渠道
}

// SetVirtualHumanCoverReq 把一张图片设为封面（排到第一张）。
type SetVirtualHumanCoverReq struct {
	ImageID idcodec.ID `json:"image_id" binding:"required" label:"图片"` // 图片 ID
}

// SubmitVirtualHumanFilingReq 给图片（或真人的全部图片）补交备案：只处理指定渠道上还没备案或失败的。
// ChannelKey 为空表示所有启用渠道。
type SubmitVirtualHumanFilingReq struct {
	ChannelKey string `json:"channel_key" label:"渠道"` // 渠道 key，留空为全部启用渠道
}

// BatchEnrollItem 是批量加入时的一张图片：名称留空取素材文件名。
type BatchEnrollItem struct {
	AssetID uint64 `json:"asset_id" binding:"required,min=1" label:"素材"` // 素材 ID
	Name    string `json:"name" label:"名称"`                              // 名称，留空取素材文件名
}

// BatchEnrollVirtualHumanReq 批量把图片加入真人库：每张图新建一个真人，并提交到指定渠道备案。
type BatchEnrollVirtualHumanReq struct {
	Items    []BatchEnrollItem `json:"items" binding:"required,min=1,max=20,dive" label:"图片"` // 一批最多 20 张
	Channels []string          `json:"channels" label:"备案渠道"`                                 // 只备案到这些渠道；留空为全部启用渠道
}

// BatchEnrollFailure 是批量加入时某一张图失败的原因（其余图片照常加入）。
type BatchEnrollFailure struct {
	AssetID uint64 `json:"asset_id"` // 素材 ID
	Name    string `json:"name"`     // 提交时用的名称
	Message string `json:"message"`  // 给用户看的原因
}

// BatchEnrollResult 是批量加入的结果：成功的真人 + 失败的图片。
type BatchEnrollResult struct {
	Items  []VirtualHumanView   `json:"items"`  // 已创建的真人（备案可能仍在审核中）
	Failed []BatchEnrollFailure `json:"failed"` // 没加进来的图片及原因
}

// CanvasPayloadRow 是查引用时取出的画布内容。
type CanvasPayloadRow struct {
	ID      uint64 // 画布主键
	Title   string // 画布标题
	Payload []byte // 画布内容（payload_json）
}
