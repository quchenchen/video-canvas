package repository

import (
	"encoding/json"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const generationDependencyGuard = "$generationInputGuard"

func singleGenerationConfirmation(changes []CanvasCollaborationChange) bool {
	if len(changes) != 1 {
		return false
	}
	change := changes[0]
	return change.Kind == "node" && change.Action == "" && len(change.Fields) == 1 &&
		change.Fields[collaborationGenerationInputField] != nil && len(change.FieldBases) == 0
}

func generationDependenciesCurrent(tx *gorm.DB, project *model.CanvasProject, nodeID string, revision uint64) (bool, error) {
	if revision == project.Revision {
		return true, nil
	}
	var records []model.CanvasCollaborationRecord
	incoming := tx.Model(&model.CanvasCollaborationRecord{}).
		Where("canvas_id = ? AND NOT deleted AND kind = 'edge' AND body->>'target' = ?", project.ID, nodeID)
	err := tx.Select("kind", "record_id", "revision", "field_versions").
		Where("canvas_id = ? AND revision > ?", project.ID, revision).
		Where("(kind = 'edge' AND body->>'target' = ?) OR (kind = 'node' AND NOT deleted AND (record_id = ? OR record_id IN (?)))",
			nodeID, nodeID, incoming.Select("body->>'source'")).Find(&records).Error
	if err != nil {
		return false, err
	}
	for _, record := range records {
		changed, err := generationDependencyChanged(record, nodeID, revision)
		if err != nil || changed {
			return false, err
		}
	}
	return generationEdgesUnchanged(tx, project, nodeID, revision)
}

func generationDependencyChanged(record model.CanvasCollaborationRecord, target string, revision uint64) (bool, error) {
	if record.Kind == "edge" {
		return true, nil
	}
	var versions map[string]uint64
	if err := json.Unmarshal(record.FieldVersions, &versions); err != nil {
		return false, err
	}
	keys := []string{"$created", "$restored", "data.text", "data.assetId", "data.activeOutputId", "data.character", "data.status"}
	if record.RecordID == target {
		keys = []string{"$created", "$restored", "data.prompt", "data.model", "data.params", "data.character", collaborationManualReferences}
	}
	for _, field := range keys {
		if versions[field] > revision {
			return true, nil
		}
	}
	return false, nil
}

func generationEdgesUnchanged(tx *gorm.DB, project *model.CanvasProject, nodeID string, revision uint64) (bool, error) {
	deleted, err := json.Marshal([]any{map[string]any{"kind": "edge", "action": "delete", "value": map[string]string{"target": nodeID}}})
	if err != nil {
		return false, err
	}
	var unchanged bool
	// 旧墓碑没有目标时从逆操作读取。逆操作也已清除时，要求重新确认输入。
	err = tx.Raw(`WITH recent_events AS (
			SELECT revision, undo FROM canvas_collaboration_events
			WHERE canvas_id = ? AND epoch = ? AND revision > ?
		)
		SELECT (SELECT count(*) FROM recent_events) = ? AND NOT EXISTS (
			SELECT 1 FROM canvas_collaboration_records edge
			JOIN recent_events event ON event.revision = edge.revision
			WHERE edge.canvas_id = ? AND edge.kind = 'edge' AND edge.deleted AND edge.body->>'target' IS NULL
				AND (event.undo IS NULL OR coalesce(event.undo->'changes', event.undo) @> CAST(? AS jsonb))
		)`, project.ID, project.CollaborationEpoch, revision, project.Revision-revision,
		project.ID, string(deleted)).Scan(&unchanged).Error
	return unchanged, err
}
