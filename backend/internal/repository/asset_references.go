package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strconv"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// assetReferencePath 是普通画布的 JSONB 候选筛选；实际类型、当前版本和节点位置由 canvasdoc 精确解析。
const assetReferencePath = `$.nodes[*] ? (
  @.data.assetId == $ids[*] || @.data.assetId == $numeric_ids[*] ||
  (@.data.kind == "audio" && (@.data.outputs[*].assetId == $ids[*] || @.data.outputs[*].assetId == $numeric_ids[*])) ||
  @.data.importedOutputs[*].assetId == $ids[*] || @.data.importedOutputs[*].assetId == $numeric_ids[*] ||
  @.data.character.voice.assetId == $ids[*] || @.data.character.voice.assetId == $numeric_ids[*] ||
  @.data.params.audios[*] == $ids[*] || @.data.params.audios[*] == $numeric_ids[*] ||
  @.data.timeline.tracks[*].clips[*].host.assetId == $ids[*] || @.data.timeline.tracks[*].clips[*].host.assetId == $numeric_ids[*] ||
  @.data.scene.thumb.assetId == $ids[*] || @.data.scene.thumb.assetId == $numeric_ids[*] ||
  @.data.stage3d.thumb.assetId == $ids[*] || @.data.stage3d.thumb.assetId == $numeric_ids[*] ||
  @.data.stage3d.glbAssetId == $ids[*] || @.data.stage3d.glbAssetId == $numeric_ids[*] ||
  @.data.stage3d.backdropAssetId == $ids[*] || @.data.stage3d.backdropAssetId == $numeric_ids[*] ||
  @.data.stage3d.props[*].glbAssetId == $ids[*] || @.data.stage3d.props[*].glbAssetId == $numeric_ids[*] ||
  @.data.stage3d.cameras[*].lastCaptureAssetId == $ids[*] || @.data.stage3d.cameras[*].lastCaptureAssetId == $numeric_ids[*] ||
  @.data.stage3d.snapshots[*].assetId == $ids[*] || @.data.stage3d.snapshots[*].assetId == $numeric_ids[*]
)`

// CanvasesUsingAssetReferences 返回该用户未删除画布中可能引用指定素材的当前内容。
// 普通画布以 JSONB 筛选候选；活动协作画布从固定图记录组装当前节点，排除历史记录与任务快照。
func (r *CanvasProjectRepository) CanvasesUsingAssetReferences(ctx context.Context, userID uint64, assetIDs []string) ([]model.CanvasPayloadRow, error) {
	if len(assetIDs) == 0 {
		return nil, nil
	}
	numericIDs := make([]uint64, 0, len(assetIDs))
	for _, id := range assetIDs {
		if value, parseErr := strconv.ParseUint(id, 10, 64); parseErr == nil {
			numericIDs = append(numericIDs, value)
		}
	}
	vars, err := json.Marshal(map[string]any{"ids": assetIDs, "numeric_ids": numericIDs})
	if err != nil {
		return nil, err
	}
	rows := make([]model.CanvasPayloadRow, 0)
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var plain []model.CanvasProject
		if err := tx.Where("user_id = ? AND collaboration_active = false AND jsonb_path_exists(payload_json, ?::jsonpath, ?::jsonb)",
			userID, assetReferencePath, string(vars)).Order("id ASC").Find(&plain).Error; err != nil {
			return err
		}
		for i := range plain {
			rows = append(rows, canvasPayloadRow(&plain[i]))
		}

		var active []model.CanvasProject
		if err := tx.Where("user_id = ? AND collaboration_active = true", userID).Order("id ASC").Find(&active).Error; err != nil {
			return err
		}
		for i := range active {
			if err := hydrateCollaborationProject(tx, &active[i]); err != nil {
				return err
			}
			rows = append(rows, canvasPayloadRow(&active[i]))
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	return rows, nil
}
