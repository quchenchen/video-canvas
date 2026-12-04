package repository

import (
	"context"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

const filingImageColumns = `f.id AS filing_id, f.image_id AS id, f.user_id, img.human_id, img.asset_id, img.sort,
	f.channel_key, f.ark_asset_id, f.status, f.error, f.created_at, f.updated_at,
	f.filing_phase, f.filing_batch_id, f.filing_paused, f.filing_can_retry, f.filing_revision, f.filing_next_at,
	f.filing_started_at, f.filing_finished_at, f.filing_name, f.filing_base_url, f.filing_group_id, f.filing_group_type,
	f.filing_project, f.filing_attempts, f.filing_code, f.filing_request_id, f.filing_history`

func (r *VirtualHumanRepository) filingImages(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("virtual_human_image_filings AS f").
		Joins("JOIN virtual_human_images AS img ON img.id = f.image_id AND img.user_id = f.user_id").
		Select(filingImageColumns)
}

// GetImageFilingByAsset 查询一张图在指定渠道的备案任务。
func (r *VirtualHumanRepository) GetImageFilingByAsset(ctx context.Context, userID, assetID uint64, channel string) (*model.VirtualHumanImage, error) {
	var filing model.VirtualHumanImage
	err := r.filingImages(ctx).Where("f.user_id = ? AND img.asset_id = ? AND f.channel_key = ?", userID, assetID, channel).Take(&filing).Error
	return &filing, translate(err)
}

func (r *VirtualHumanRepository) attachImageFilings(ctx context.Context, userID uint64, images []model.VirtualHumanImage) error {
	if len(images) == 0 {
		return nil
	}
	ids := make([]uint64, 0, len(images))
	for _, image := range images {
		ids = append(ids, image.ID)
	}
	var rows []model.VirtualHumanImage
	if err := r.filingImages(ctx).Where("f.user_id = ? AND f.image_id IN ?", userID, ids).Order("f.image_id, f.id").Find(&rows).Error; err != nil {
		return err
	}
	byImage := make(map[uint64][]model.VirtualHumanImage, len(images))
	for _, row := range rows {
		byImage[row.ID] = append(byImage[row.ID], row)
	}
	for i, image := range images {
		if filings := byImage[image.ID]; len(filings) > 0 {
			image = filings[0]
			image.Filings = filings
			images[i] = image
		}
	}
	return nil
}

func (r *VirtualHumanRepository) createImageFilings(img *model.VirtualHumanImage) error {
	jobs := img.Filings
	if len(jobs) == 0 && img.ChannelKey != "" {
		jobs = []model.VirtualHumanImage{*img}
	}
	for i := range jobs {
		job := &jobs[i]
		job.ID, job.UserID, job.FilingBatchID = img.ID, img.UserID, img.FilingBatchID
		if err := r.createImageFiling(job); err != nil {
			return err
		}
		if img.FilingID == 0 {
			img.FilingID = job.FilingID
		}
	}
	img.Filings = jobs
	return nil
}

func (r *VirtualHumanRepository) createImageFiling(job *model.VirtualHumanImage) error {
	row := model.VirtualHumanImageFiling{
		UserID: job.UserID, ImageID: job.ID, ChannelKey: job.ChannelKey,
		ArkAssetID: job.ArkAssetID, Status: job.Status, Error: job.Error,
		FilingBatchID: job.FilingBatchID, FilingNextAt: job.FilingNextAt, FilingDetails: job.FilingDetails,
	}
	if err := r.db.Create(&row).Error; err != nil {
		if isUniqueViolation(err) {
			return ErrDuplicate
		}
		return err
	}
	job.FilingID = row.ID
	return nil
}

// AddImageFiling 给已有图片登记缺失的渠道，重复提交由唯一索引保护。
func (r *VirtualHumanRepository) AddImageFiling(ctx context.Context, job *model.VirtualHumanImage) error {
	return r.WithTx(ctx, func(tx *VirtualHumanRepository) error {
		var img model.VirtualHumanImage
		err := tx.db.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND user_id = ? AND asset_id = ?", job.ID, job.UserID, job.AssetID).Take(&img).Error
		if err != nil {
			return translate(err)
		}
		return tx.createImageFiling(job)
	})
}

func (r *VirtualHumanRepository) replaceImageAsset(job *model.VirtualHumanImage, previousAsset uint64) error {
	if previousAsset == job.AssetID {
		return nil
	}
	var others int64
	if err := r.db.Model(&model.VirtualHumanImageFiling{}).
		Where("user_id = ? AND image_id = ? AND id <> ?", job.UserID, job.ID, job.FilingID).Count(&others).Error; err != nil {
		return err
	}
	if others > 0 {
		return ErrFilingChanged
	}
	err := r.db.Model(&model.VirtualHumanImage{}).Where("id = ? AND user_id = ?", job.ID, job.UserID).UpdateColumn("asset_id", job.AssetID).Error
	if isUniqueViolation(err) {
		return ErrDuplicate
	}
	return err
}

func (r *VirtualHumanRepository) deleteImageFilings(userID, imageID uint64) error {
	err := r.db.Where("user_id = ? AND image_id = ?", userID, imageID).Delete(&model.VirtualHumanImageFiling{}).Error
	return err
}

// DeleteImageWithFilings 仅在所有渠道仍处于已检查版本时删除本地图片。
func (r *VirtualHumanRepository) DeleteImageWithFilings(ctx context.Context, image *model.VirtualHumanImage) error {
	return r.WithTx(ctx, func(tx *VirtualHumanRepository) error {
		var img model.VirtualHumanImage
		if err := tx.db.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND user_id = ?", image.ID, image.UserID).Take(&img).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrFilingChanged
			}
			return err
		}
		var jobs []model.VirtualHumanImageFiling
		err := tx.db.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("user_id = ? AND image_id = ?", image.UserID, image.ID).Find(&jobs).Error
		if err != nil {
			return err
		}
		revisions := make(map[uint64]int64, len(image.Filings))
		for _, job := range image.Filings {
			revisions[job.FilingID] = job.FilingRevision
		}
		if len(revisions) != len(jobs) {
			return ErrFilingChanged
		}
		for _, job := range jobs {
			if rev, ok := revisions[job.ID]; !ok || rev != job.FilingRevision {
				return ErrFilingChanged
			}
		}
		if err := tx.deleteImageFilings(image.UserID, image.ID); err != nil {
			return err
		}
		return tx.db.Where("user_id = ? AND id = ?", image.UserID, image.ID).Delete(&model.VirtualHumanImage{}).Error
	})
}
