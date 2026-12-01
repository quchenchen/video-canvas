package repository

import (
	"context"
	"encoding/json"
	"errors"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// VirtualHumanRepository 真人库（virtual_humans、virtual_human_images）的数据访问。所有查询都带 user_id 条件。
type VirtualHumanRepository struct {
	db *gorm.DB
}

// NewVirtualHumanRepository 创建真人库仓储。
func NewVirtualHumanRepository(db *gorm.DB) *VirtualHumanRepository {
	return &VirtualHumanRepository{db: db}
}

// ListHumans 返回用户全部真人，新建的在前（created_at、id 倒序）。
func (r *VirtualHumanRepository) ListHumans(ctx context.Context, userID uint64) ([]model.VirtualHuman, error) {
	var rows []model.VirtualHuman
	err := r.db.WithContext(ctx).Where("user_id = ?", userID).Order("created_at DESC, id DESC").Find(&rows).Error
	return rows, err
}

// CountHumans 统计用户的真人数。
func (r *VirtualHumanRepository) CountHumans(ctx context.Context, userID uint64) (int64, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&model.VirtualHuman{}).Where("user_id = ?", userID).Count(&n).Error
	return n, err
}

// GetHuman 按 id + user_id 查询真人，不存在或不属于该用户返回 ErrNotFound。
func (r *VirtualHumanRepository) GetHuman(ctx context.Context, userID, id uint64) (*model.VirtualHuman, error) {
	var h model.VirtualHuman
	if err := r.db.WithContext(ctx).Where("id = ? AND user_id = ?", id, userID).First(&h).Error; err != nil {
		return nil, translate(err)
	}
	return &h, nil
}

// RenameHuman 修改真人名称，不存在或不属于该用户返回 ErrNotFound。
func (r *VirtualHumanRepository) RenameHuman(ctx context.Context, userID, id uint64, name string) error {
	res := r.db.WithContext(ctx).Model(&model.VirtualHuman{}).Where("id = ? AND user_id = ?", id, userID).Update("name", name)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// CreateHumanWithImageAndFilings 在一个事务里新建真人、第一张图片和它在各渠道的备案行，
// 成功后三者的 ID 已回填（img.HumanID 指向新真人，filings 的 ImageID 指向新图片）。
// 这张素材已在该用户的真人库里返回 ErrDuplicate。
func (r *VirtualHumanRepository) CreateHumanWithImageAndFilings(
	ctx context.Context, h *model.VirtualHuman, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling,
) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(h).Error; err != nil {
			return err
		}
		img.HumanID = h.ID
		if err := tx.Create(img).Error; err != nil {
			if isUniqueViolation(err) {
				return ErrDuplicate
			}
			return err
		}
		return createFilings(tx, img, filings)
	})
}

// DeleteHuman 在一个事务里删除真人、它的全部图片行和备案行，不动 assets；不存在或不属于该用户返回 ErrNotFound。
func (r *VirtualHumanRepository) DeleteHuman(ctx context.Context, userID, id uint64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		sub := tx.Model(&model.VirtualHumanImage{}).Select("id").Where("human_id = ? AND user_id = ?", id, userID)
		if err := tx.Where("user_id = ? AND image_id IN (?)", userID, sub).Delete(&model.VirtualHumanImageFiling{}).Error; err != nil {
			return err
		}
		if err := tx.Where("human_id = ? AND user_id = ?", id, userID).Delete(&model.VirtualHumanImage{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.VirtualHuman{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// ListImages 返回用户全部真人图片，按真人、sort、id 升序（每个真人的第一张是封面）。
func (r *VirtualHumanRepository) ListImages(ctx context.Context, userID uint64) ([]model.VirtualHumanImage, error) {
	var rows []model.VirtualHumanImage
	err := r.db.WithContext(ctx).Where("user_id = ?", userID).Order("human_id ASC, sort ASC, id ASC").Find(&rows).Error
	return rows, err
}

// ListImagesByHuman 返回一个真人的图片，按 sort、id 升序；真人不存在时返回空切片。
func (r *VirtualHumanRepository) ListImagesByHuman(ctx context.Context, userID, humanID uint64) ([]model.VirtualHumanImage, error) {
	var rows []model.VirtualHumanImage
	err := r.db.WithContext(ctx).Where("user_id = ? AND human_id = ?", userID, humanID).Order("sort ASC, id ASC").Find(&rows).Error
	return rows, err
}

// GetImage 按 id + user_id 查询图片，不存在或不属于该用户返回 ErrNotFound。
func (r *VirtualHumanRepository) GetImage(ctx context.Context, userID, id uint64) (*model.VirtualHumanImage, error) {
	var img model.VirtualHumanImage
	if err := r.db.WithContext(ctx).Where("id = ? AND user_id = ?", id, userID).First(&img).Error; err != nil {
		return nil, translate(err)
	}
	return &img, nil
}

// GetImageByAsset 按 user_id + asset_id 查询图片，不在真人库里返回 ErrNotFound。
func (r *VirtualHumanRepository) GetImageByAsset(ctx context.Context, userID, assetID uint64) (*model.VirtualHumanImage, error) {
	var img model.VirtualHumanImage
	if err := r.db.WithContext(ctx).Where("user_id = ? AND asset_id = ?", userID, assetID).First(&img).Error; err != nil {
		return nil, translate(err)
	}
	return &img, nil
}

// ListFilings 返回用户全部图片的备案记录，按图片、渠道排列。
func (r *VirtualHumanRepository) ListFilings(ctx context.Context, userID uint64) ([]model.VirtualHumanImageFiling, error) {
	var rows []model.VirtualHumanImageFiling
	err := r.db.WithContext(ctx).Where("user_id = ?", userID).Order("image_id ASC, id ASC").Find(&rows).Error
	return rows, err
}

// ListFilingsByImage 返回一张图片在各渠道的备案记录，按创建顺序。
func (r *VirtualHumanRepository) ListFilingsByImage(ctx context.Context, userID, imageID uint64) ([]model.VirtualHumanImageFiling, error) {
	var rows []model.VirtualHumanImageFiling
	err := r.db.WithContext(ctx).Where("user_id = ? AND image_id = ?", userID, imageID).Order("id ASC").Find(&rows).Error
	return rows, err
}

// GetFilingByAssetChannel 按 (用户, 素材, 渠道) 查备案记录，没有返回 ErrNotFound。
// 生成时按任务所走的渠道查它：一张图可能只在其中一个渠道备案过。
func (r *VirtualHumanRepository) GetFilingByAssetChannel(ctx context.Context, userID, assetID uint64, channelKey string) (*model.VirtualHumanImageFiling, error) {
	var f model.VirtualHumanImageFiling
	if err := r.db.WithContext(ctx).Where("user_id = ? AND asset_id = ? AND channel_key = ?", userID, assetID, channelKey).
		First(&f).Error; err != nil {
		return nil, translate(err)
	}
	return &f, nil
}

// CreateFiling 新建一条备案记录：同一 (用户, 素材, 渠道) 重复返回 ErrDuplicate。
func (r *VirtualHumanRepository) CreateFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error {
	if err := r.db.WithContext(ctx).Create(f).Error; err != nil {
		if isUniqueViolation(err) {
			return ErrDuplicate
		}
		return err
	}
	return nil
}

// UpdateFiling 写回一条备案的方舟素材 ID、状态与失败原因，不存在返回 ErrNotFound。
func (r *VirtualHumanRepository) UpdateFiling(ctx context.Context, f *model.VirtualHumanImageFiling) error {
	res := r.db.WithContext(ctx).Model(&model.VirtualHumanImageFiling{}).Where("id = ? AND user_id = ?", f.ID, f.UserID).
		Updates(map[string]any{"ark_asset_id": f.ArkAssetID, "status": f.Status, "error": f.Error})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteFiling 删除一条备案记录，不存在返回 ErrNotFound。
func (r *VirtualHumanRepository) DeleteFiling(ctx context.Context, userID, id uint64) error {
	res := r.db.WithContext(ctx).Where("id = ? AND user_id = ?", id, userID).Delete(&model.VirtualHumanImageFiling{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// createFilings 在一张图片下批量插入备案行：先回填 ImageID，插入后回填 ID（调用方拿到的切片与这里共用底层数组）。
func createFilings(tx *gorm.DB, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling) error {
	if len(filings) == 0 {
		return nil
	}
	for i := range filings {
		filings[i].ImageID = img.ID
	}
	return tx.Create(&filings).Error
}

// SetImageSort 修改图片顺序，不存在返回 ErrNotFound。
func (r *VirtualHumanRepository) SetImageSort(ctx context.Context, userID, id uint64, sort int) error {
	res := r.db.WithContext(ctx).Model(&model.VirtualHumanImage{}).Where("id = ? AND user_id = ?", id, userID).Update("sort", sort)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteImage 删除一张图片和它的备案行，不动 assets；不存在返回 ErrNotFound。
func (r *VirtualHumanRepository) DeleteImage(ctx context.Context, userID, id uint64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("user_id = ? AND image_id = ?", userID, id).Delete(&model.VirtualHumanImageFiling{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.VirtualHumanImage{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// characterAssetPath 找出主图或补充图引用了 $ids 里任一素材的角色卡节点（lax 模式下 == 两边是序列时任一相等即为真）。
const characterAssetPath = `$.nodes[*] ? (@.data.kind == "character" && ` +
	`(@.data.assetId == $ids[*] || @.data.character.extras[*].assetId == $ids[*]))`

// CanvasesUsingAssets 返回该用户未删除的画布里，角色卡主图或补充图用到这些素材（十进制字符串）的画布内容。
// SQL 只做粗筛，具体是哪个节点用了哪张图由调用方解析画布内容得到。
func (r *CanvasProjectRepository) CanvasesUsingAssets(ctx context.Context, userID uint64, assetIDs []string) ([]model.CanvasPayloadRow, error) {
	if len(assetIDs) == 0 {
		return nil, nil
	}
	vars, err := json.Marshal(map[string]any{"ids": assetIDs})
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ID          uint64
		Title       string
		PayloadJSON []byte
	}
	err = r.db.WithContext(ctx).Model(&model.CanvasProject{}).Select("id, title, payload_json").
		Where("user_id = ? AND jsonb_path_exists(payload_json, ?::jsonpath, ?::jsonb)", userID, characterAssetPath, string(vars)).
		Order("id ASC").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]model.CanvasPayloadRow, 0, len(rows))
	for _, row := range rows {
		out = append(out, model.CanvasPayloadRow{ID: row.ID, Title: row.Title, Payload: row.PayloadJSON})
	}
	return out, nil
}

// errHumanGone 只在本文件内部使用：事务中途发现真人已被删除。
var errHumanGone = errors.New("virtual human gone")

// CreateImageInHumanWithFilings 在事务里确认真人仍存在后新建图片和它的备案行：
// 真人不存在返回 ErrNotFound，素材重复返回 ErrDuplicate。
// 和 GetHuman + Create 分开调用相比，避免真人刚被删掉时留下没有主人的图片行。
func (r *VirtualHumanRepository) CreateImageInHumanWithFilings(
	ctx context.Context, img *model.VirtualHumanImage, filings []model.VirtualHumanImageFiling,
) error {
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var n int64
		if err := tx.Model(&model.VirtualHuman{}).Where("id = ? AND user_id = ?", img.HumanID, img.UserID).
			Count(&n).Error; err != nil {
			return err
		}
		if n == 0 {
			return errHumanGone
		}
		if err := tx.Create(img).Error; err != nil {
			return err
		}
		return createFilings(tx, img, filings)
	})
	switch {
	case errors.Is(err, errHumanGone):
		return ErrNotFound
	case err != nil && isUniqueViolation(err):
		return ErrDuplicate
	}
	return err
}
