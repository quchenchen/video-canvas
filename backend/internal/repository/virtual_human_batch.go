package repository

import (
	"context"
	"errors"
	"strconv"

	"video-canvas/internal/model"
)

// ErrVirtualHumanCapacity 表示事务内复核时发现真人或图片已满。
var ErrVirtualHumanCapacity = errors.New("virtual human capacity reached")

func (r *VirtualHumanRepository) lockFilingUser(userID uint64) error {
	return r.db.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", "virtual-human:"+strconv.FormatUint(userID, 10)).Error
}

// FindFilingBatch 按用户和幂等键查找已提交记录。
func (r *VirtualHumanRepository) FindFilingBatch(ctx context.Context, userID uint64, key string) (*model.FilingBatch, error) {
	var batch model.FilingBatch
	err := r.db.WithContext(ctx).Where("user_id = ? AND request_key = ?", userID, key).Take(&batch).Error
	return &batch, translate(err)
}

// GetFilingBatch 只查询当前用户的批次。
func (r *VirtualHumanRepository) GetFilingBatch(ctx context.Context, userID, id uint64) (*model.FilingBatch, error) {
	var batch model.FilingBatch
	err := r.db.WithContext(ctx).Where("id = ? AND user_id = ?", id, userID).Take(&batch).Error
	return &batch, translate(err)
}

// GetAdminFilingBatch 在已鉴权的管理入口按批次编号查询。
func (r *VirtualHumanRepository) GetAdminFilingBatch(ctx context.Context, id uint64) (*model.FilingBatch, error) {
	var batch model.FilingBatch
	err := r.db.WithContext(ctx).Where("id = ?", id).Take(&batch).Error
	return &batch, translate(err)
}

// ListFilingBatches 按倒序游标查历史提交。
func (r *VirtualHumanRepository) ListFilingBatches(ctx context.Context, userID, before uint64, limit int, filter string) ([]model.FilingBatch, error) {
	var batches []model.FilingBatch
	query := r.db.WithContext(ctx).Where("user_id = ?", userID)
	if before > 0 {
		query = query.Where("id < ?", before)
	}
	const pending = `SELECT 1 FROM virtual_human_image_filings AS image
		WHERE image.filing_batch_id = filing_batches.id AND image.user_id = filing_batches.user_id AND image.status = 'pending'`
	switch filter {
	case "running":
		query = query.Where("EXISTS (" + pending + ")")
	case "finished":
		query = query.Where("NOT EXISTS (" + pending + ")")
	case "attention":
		query = query.Where(`EXISTS (SELECT 1 FROM filing_batch_items AS item WHERE item.batch_id = filing_batches.id
			AND item.user_id = filing_batches.user_id AND item.image_id = 0)
			OR EXISTS (SELECT 1 FROM virtual_human_image_filings AS image WHERE image.filing_batch_id = filing_batches.id
			AND image.user_id = filing_batches.user_id AND (image.status = 'failed' OR image.filing_phase = ?
			OR (image.filing_phase = ? AND image.filing_next_at IS NULL)))`, model.FilingUncertain, model.FilingProcessing)
	}
	err := query.Order("id DESC").Limit(limit).Find(&batches).Error
	return batches, err
}

// ListFilingBatchItems 按提交顺序返回原批次各项。
func (r *VirtualHumanRepository) ListFilingBatchItems(ctx context.Context, userID, batchID uint64) ([]model.FilingBatchItem, error) {
	var rows []model.FilingBatchItem
	err := r.db.WithContext(ctx).Where("user_id = ? AND batch_id = ?", userID, batchID).Order("id").Find(&rows).Error
	return rows, err
}

// ListFilingBatchImages 加载当下仍存在的备案图片。
func (r *VirtualHumanRepository) ListFilingBatchImages(ctx context.Context, userID, batchID uint64) ([]model.VirtualHumanImage, error) {
	var rows []model.VirtualHumanImage
	const filingCount = `, (SELECT count(*) FROM virtual_human_image_filings AS other
		WHERE other.user_id = f.user_id AND other.image_id = f.image_id) AS filing_count`
	err := r.filingImages(ctx).Select(filingImageColumns+filingCount).
		Where("f.user_id = ? AND f.filing_batch_id = ?", userID, batchID).Order("f.id").Find(&rows).Error
	return rows, err
}

// ListFilingBatchEvents 返回批次最近的脱敏尝试记录。
func (r *VirtualHumanRepository) ListFilingBatchEvents(ctx context.Context, userID, batchID uint64, includeProviderCalls bool) ([]model.FilingBatchEvent, error) {
	var rows []model.FilingBatchEvent
	query := r.db.WithContext(ctx).Where("user_id = ? AND batch_id = ?", userID, batchID)
	if !includeProviderCalls {
		query = query.Where("action = ''")
	}
	err := query.Order("id DESC").Limit(500).Find(&rows).Error
	return rows, err
}

// SetFilingBatchPaused 原子更新批次状态及其发送保护。
func (r *VirtualHumanRepository) SetFilingBatchPaused(ctx context.Context, userID, batchID uint64, paused bool) error {
	return r.WithTx(ctx, func(tx *VirtualHumanRepository) error {
		result := tx.db.Model(&model.FilingBatch{}).Where("user_id = ? AND id = ?", userID, batchID).Update("paused", paused)
		if err := updateResult(result.Error, result.RowsAffected); err != nil {
			return err
		}
		return tx.db.Model(&model.VirtualHumanImageFiling{}).Where("user_id = ? AND filing_batch_id = ?", userID, batchID).UpdateColumn("filing_paused", paused).Error
	})
}

func updateResult(err error, affected int64) error {
	if err == nil && affected == 0 {
		return ErrNotFound
	}
	return err
}

// CommitFilingBatch 在同一事务复核配额并登记批次和单图任务。
func (r *VirtualHumanRepository) CommitFilingBatch(ctx context.Context, input model.FilingBatchWrite) (*model.FilingBatch, error) {
	var output *model.FilingBatch
	err := r.WithTx(ctx, func(tx *VirtualHumanRepository) error {
		if err := tx.lockFilingUser(input.UserID); err != nil {
			return err
		}
		batch, err := tx.FindFilingBatch(ctx, input.UserID, input.RequestKey)
		if err == nil {
			output = batch
			if batch.RequestHash != input.RequestHash {
				return ErrDuplicate
			}
			return nil
		}
		if !errors.Is(err, ErrNotFound) {
			return err
		}
		output, err = tx.insertFilingBatch(ctx, input)
		return err
	})
	return output, err
}

type filingBatchDestination struct {
	humanID   uint64
	name      string
	humans    int64
	remaining int
	sort      int
}

func (r *VirtualHumanRepository) insertFilingBatch(ctx context.Context, input model.FilingBatchWrite) (*model.FilingBatch, error) {
	destination, err := r.batchDestination(ctx, input)
	if err != nil {
		return nil, err
	}
	batch := &model.FilingBatch{UserID: input.UserID, Mode: input.Mode, RequestKey: input.RequestKey, RequestHash: input.RequestHash}
	if err := r.db.Create(batch).Error; err != nil {
		return nil, err
	}
	for _, entry := range input.Entries {
		item := &model.FilingBatchItem{UserID: batch.UserID, BatchID: batch.ID, AssetID: entry.AssetID, HumanID: entry.HumanID, Name: entry.Name, Reason: entry.Reason}
		if entry.Image != nil && item.Reason == "" {
			if err := r.insertFilingBatchImage(ctx, input.Mode, destination, item, entry.Image); err != nil {
				return nil, err
			}
		}
		if err := r.db.Create(item).Error; err != nil {
			return nil, err
		}
	}
	return batch, nil
}

func (r *VirtualHumanRepository) batchDestination(ctx context.Context, input model.FilingBatchWrite) (*filingBatchDestination, error) {
	destination := &filingBatchDestination{name: input.Name, remaining: model.MaxVirtualHumanImages}
	if input.Mode != model.FilingBatchExisting {
		count, err := r.CountHumans(ctx, input.UserID)
		destination.humans = count
		return destination, err
	}
	if err := r.lockHuman(input.UserID, input.HumanID); err != nil {
		return nil, err
	}
	human, err := r.GetHuman(ctx, input.UserID, input.HumanID)
	if err != nil {
		return nil, err
	}
	destination.humanID, destination.name = human.ID, human.Name
	images, err := r.ListImagesByHuman(ctx, input.UserID, human.ID)
	for _, image := range images {
		destination.remaining--
		destination.sort = max(destination.sort, image.Sort+1)
	}
	return destination, err
}

func (r *VirtualHumanRepository) insertFilingBatchImage(ctx context.Context, mode string, destination *filingBatchDestination, item *model.FilingBatchItem, image *model.VirtualHumanImage) error {
	prior, err := r.GetImageByAsset(ctx, item.UserID, item.AssetID)
	if err == nil {
		item.Reason, item.HumanID = "already_enrolled", prior.HumanID
		return nil
	}
	if !errors.Is(err, ErrNotFound) {
		return err
	}
	if mode != model.FilingBatchEach && destination.remaining <= 0 {
		item.Reason = "image_limit"
		return nil
	}
	if mode == model.FilingBatchEach || destination.humanID == 0 {
		if destination.humans >= model.MaxVirtualHumans {
			item.Reason = "human_limit"
			return nil
		}
		name := destination.name
		if mode == model.FilingBatchEach {
			name = item.Name
		}
		human := model.VirtualHuman{UserID: item.UserID, Name: name}
		if err := r.db.Create(&human).Error; err != nil {
			return err
		}
		destination.humanID, destination.name = human.ID, name
		destination.humans++
	}
	item.HumanID, item.Name = destination.humanID, destination.name
	image.HumanID, image.FilingBatchID, image.Sort = item.HumanID, item.BatchID, destination.sort
	if err := r.db.Create(image).Error; err != nil {
		return err
	}
	item.ImageID = image.ID
	if err := r.createImageFilings(image); err != nil {
		return err
	}
	if mode != model.FilingBatchEach {
		destination.remaining--
		destination.sort++
	}
	for _, job := range image.Filings {
		if err := r.recordFilingBatchEvent(&job); err != nil {
			return err
		}
	}
	return nil
}

func (r *VirtualHumanRepository) recordFilingBatchEvent(image *model.VirtualHumanImage) error {
	event := model.FilingBatchEvent{BatchID: image.FilingBatchID, UserID: image.UserID, ImageID: image.ID, Channel: image.ChannelKey,
		Phase: image.FilingPhase, Attempt: image.FilingAttempts, Code: image.FilingCode, RequestID: image.FilingRequestID, Message: image.Error, NextAt: image.FilingNextAt}
	return r.db.Create(&event).Error
}

func (r *VirtualHumanRepository) recordFilingProviderCalls(image *model.VirtualHumanImage) error {
	var events []model.FilingBatchEvent
	for _, call := range image.FilingProviderCalls {
		events = append(events, model.FilingBatchEvent{BatchID: image.FilingBatchID, UserID: image.UserID, ImageID: image.ID,
			Channel: image.ChannelKey, Phase: image.FilingPhase, Attempt: image.FilingAttempts, Action: call.Action,
			DurationMS: call.DurationMS, Code: call.Code, RequestID: call.RequestID, HTTPStatus: call.HTTPStatus})
	}
	if len(events) == 0 {
		return nil
	}
	return r.db.Create(&events).Error
}

// FilingChannelStats 聚合当前图片结果及最近一周的方舟调用耗时。
func (r *VirtualHumanRepository) FilingChannelStats(ctx context.Context) ([]model.FilingChannelStats, error) {
	var rows []model.FilingChannelStats
	const query = `WITH images AS (
		SELECT channel_key AS channel, count(*) FILTER (WHERE status = 'pending') AS pending,
			count(*) FILTER (WHERE status = 'active') AS active, count(*) FILTER (WHERE status = 'failed') AS failed,
			count(filing_finished_at) FILTER (WHERE status IN ('active', 'failed')) AS completed_tasks,
			coalesce(avg(extract(epoch FROM filing_finished_at - created_at) * 1000)
				FILTER (WHERE status IN ('active', 'failed'))::bigint, 0) AS avg_task_ms
		FROM virtual_human_image_filings WHERE channel_key <> '' GROUP BY channel_key
	), calls AS (
		SELECT channel, count(*) AS provider_calls, avg(duration_ms)::bigint AS avg_provider_ms
		FROM filing_batch_events WHERE action <> '' AND channel <> '' AND created_at >= now() - interval '7 days' GROUP BY channel
	)
	SELECT images.*, coalesce(calls.provider_calls, 0) AS provider_calls, coalesce(calls.avg_provider_ms, 0) AS avg_provider_ms
	FROM images LEFT JOIN calls USING (channel) ORDER BY channel`
	if err := r.db.WithContext(ctx).Raw(query).Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, r.loadFilingFailureReasons(ctx, rows)
}

func (r *VirtualHumanRepository) loadFilingFailureReasons(ctx context.Context, rows []model.FilingChannelStats) error {
	var failures []struct {
		Channel string
		model.FilingFailureCount
	}
	const query = `SELECT channel_key AS channel, coalesce(nullif(filing_code, ''), nullif(filing_phase, ''), 'unknown') AS code, count(*) AS count
		FROM virtual_human_image_filings WHERE channel_key <> '' AND status = 'failed' GROUP BY channel, code ORDER BY count DESC, code`
	if err := r.db.WithContext(ctx).Raw(query).Scan(&failures).Error; err != nil {
		return err
	}
	byChannel := make(map[string][]model.FilingFailureCount)
	for _, row := range failures {
		byChannel[row.Channel] = append(byChannel[row.Channel], row.FilingFailureCount)
	}
	for index := range rows {
		rows[index].FailureReasons = append([]model.FilingFailureCount{}, byChannel[rows[index].Channel]...)
	}
	return nil
}
