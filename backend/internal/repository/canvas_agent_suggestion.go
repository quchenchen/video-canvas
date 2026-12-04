package repository

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

const agentSuggestionLifetime = 7 * 24 * time.Hour

func storeAgentSuggestion(tx *gorm.DB, in CommitInput, changes []CanvasCollaborationChange) (string, error) {
	if len(in.MediaImports) > 0 || len(changes) == 0 {
		return "", nil
	}
	proposed := make([]CanvasCollaborationChange, 0, len(changes))
	for _, change := range changes {
		if change.Action != "" || len(change.Fields) == 0 {
			return "", nil
		}
		for field := range change.Fields {
			switch field {
			case "data.prompt", "data.text", "data.label", "data.color", "data.labelColor", "data.model", "data.params", "position":
			default:
				return "", nil
			}
		}
		change.RecordBase = in.BaseRevision
		for _, base := range change.FieldBases {
			change.RecordBase = min(change.RecordBase, base)
		}
		change.FieldBases = nil
		proposed = append(proposed, change)
	}
	raw, err := json.Marshal(proposed)
	if err != nil {
		return "", err
	}
	key := in.Mutation.IdemKey
	if key == "" {
		key = in.Mutation.ToolCallID
	}
	digest := sha256.Sum256([]byte(fmt.Sprintf("suggestion/%d/%d/%d/%d/%s", in.CanvasID, in.UserID, in.CollaborationEpoch, in.Mutation.RunID, key)))
	id := hex.EncodeToString(digest[:])
	suggestion := model.CanvasAgentSuggestion{ID: id, CanvasID: in.CanvasID, ActorID: in.UserID,
		Epoch: in.CollaborationEpoch, Changes: datatypes.JSON(raw), Status: "pending"}
	return id, tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&suggestion).Error
}

// CanvasAgentSuggestionField 是一个可比较的建议字段。
type CanvasAgentSuggestionField struct {
	RecordID string          `json:"recordId"`
	Field    string          `json:"field"`
	Current  json.RawMessage `json:"current"`
	Proposed json.RawMessage `json:"proposed"`
}

// CanvasAgentSuggestionReview 给出同一确认版本上的比较值。
type CanvasAgentSuggestionReview struct {
	ID        string                       `json:"id"`
	Revision  uint64                       `json:"revision"`
	Available bool                         `json:"available"`
	Fields    []CanvasAgentSuggestionField `json:"fields"`
}

// CanvasAgentSuggestionOutcome 返回已持久化的处理结果。
type CanvasAgentSuggestionOutcome struct {
	Status   string `json:"status"`
	Revision uint64 `json:"revision"`
}

// ListAgentSuggestions 查询画布当前代数下当前编辑者的可恢复建议。
func (r *CanvasCollaborationRepository) ListAgentSuggestions(ctx context.Context, actor, canvas, epoch uint64) ([]CanvasAgentSuggestionReview, error) {
	reviews := make([]CanvasAgentSuggestionReview, 0)
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := readAgentSuggestionCanvas(tx, actor, canvas, epoch)
		if err != nil {
			return err
		}
		var items []model.CanvasAgentSuggestion
		if err := agentSuggestionScope(tx, actor, canvas, epoch).Where("status = 'pending'").
			Order("created_at DESC, id").Limit(20).Find(&items).Error; err != nil {
			return err
		}
		for _, item := range items {
			review, err := reviewAgentSuggestion(tx, project.Revision, item)
			if err != nil {
				return err
			}
			reviews = append(reviews, review)
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return reviews, err
}

func readAgentSuggestionCanvas(tx *gorm.DB, actor, canvas, epoch uint64) (*model.CanvasProject, error) {
	if _, scoped := model.CanvasAutomationFromContext(tx.Statement.Context); scoped {
		return nil, ErrNotFound
	}
	project, _, err := collaborationReplayGrant(tx, canvas, actor)
	if err != nil {
		return nil, err
	}
	if !project.CollaborationCanGenerate {
		return nil, ErrNotFound
	}
	if !project.CollaborationActive || project.CollaborationEpoch != epoch {
		return nil, ErrCanvasCollaborationSession
	}
	return project, nil
}

func lockAgentSuggestionCanvas(tx *gorm.DB, actor, canvas, epoch uint64) (*model.CanvasProject, error) {
	if _, scoped := model.CanvasAutomationFromContext(tx.Statement.Context); scoped {
		return nil, ErrNotFound
	}
	project, _, err := lockEditableCollaboration(tx, canvas, actor, epoch)
	if err != nil {
		return nil, err
	}
	return project, requireCanvasGeneration(tx, project, actor)
}

func agentSuggestionScope(tx *gorm.DB, actor, canvas, epoch uint64) *gorm.DB {
	return tx.Model(&model.CanvasAgentSuggestion{}).Where("canvas_id = ? AND actor_id = ? AND epoch = ? AND created_at > ?",
		canvas, actor, epoch, tx.NowFunc().Add(-agentSuggestionLifetime))
}

func reviewAgentSuggestion(tx *gorm.DB, revision uint64, item model.CanvasAgentSuggestion) (CanvasAgentSuggestionReview, error) {
	review := CanvasAgentSuggestionReview{ID: item.ID, Revision: revision, Available: true}
	var changes []CanvasCollaborationChange
	if err := json.Unmarshal(item.Changes, &changes); err != nil {
		return review, err
	}
	records, err := collaborationRecordIndex(tx, item.CanvasID, changes)
	if err != nil {
		return review, err
	}
	for _, change := range changes {
		record := records[[2]string{change.Kind, change.ID}]
		fields, err := suggestionRecordFields(record, change.RecordBase)
		if err != nil {
			return review, err
		}
		review.Available = review.Available && fields != nil
		for _, field := range slices.Sorted(maps.Keys(change.Fields)) {
			entry := CanvasAgentSuggestionField{RecordID: change.ID, Field: field, Proposed: change.Fields[field]}
			if fields != nil {
				entry.Current = fields.get(field)
			}
			review.Fields = append(review.Fields, entry)
		}
	}
	return review, nil
}

func suggestionRecordFields(record model.CanvasCollaborationRecord, base uint64) (*collaborationFields, error) {
	if record.RecordID == "" || record.Deleted {
		return nil, nil
	}
	fields, err := decodeCollaborationFields(record.Body, record.FieldVersions)
	if err != nil {
		return nil, err
	}
	if base > 0 && max(fields.versions["$created"], fields.versions["$restored"]) > base {
		return nil, nil
	}
	return fields, nil
}

// DecideAgentSuggestion 事务内复核权限、比较版本，并幂等应用或放弃一条建议。
func (r *CanvasCollaborationRepository) DecideAgentSuggestion(ctx context.Context, actor, canvas uint64, id string, req model.CanvasAgentSuggestionDecision) (*CanvasAgentSuggestionOutcome, error) {
	if req.Apply == nil || req.Epoch == 0 || req.Revision == 0 || len(id) != 64 || !collaborationOpID.MatchString(id) {
		return nil, ErrCanvasCollaborationInvalidBatch
	}
	var outcome CanvasAgentSuggestionOutcome
	err := r.WithTx(ctx, func(tx *gorm.DB) error {
		project, err := lockAgentSuggestionCanvas(tx, actor, canvas, req.Epoch)
		if err != nil {
			return err
		}
		var item model.CanvasAgentSuggestion
		if err := agentSuggestionScope(tx, actor, canvas, req.Epoch).Where("id = ?", id).Take(&item).Error; err != nil {
			return translate(err)
		}
		if item.Status == "pending" {
			if err := decidePendingAgentSuggestion(tx, project, &item, req); err != nil {
				return err
			}
		}
		outcome = CanvasAgentSuggestionOutcome{Status: item.Status, Revision: item.ResultRevision}
		return nil
	})
	return &outcome, err
}

func decidePendingAgentSuggestion(tx *gorm.DB, project *model.CanvasProject, item *model.CanvasAgentSuggestion, req model.CanvasAgentSuggestionDecision) error {
	item.Status, item.ResultRevision = "dismissed", project.Revision
	if *req.Apply {
		revision, err := applyAgentSuggestion(tx, project, *item, req.Revision)
		if err != nil {
			return err
		}
		item.Status, item.ResultRevision = "applied", revision
	}
	return tx.Model(item).Updates(map[string]any{"status": item.Status, "result_revision": item.ResultRevision}).Error
}

func applyAgentSuggestion(tx *gorm.DB, project *model.CanvasProject, item model.CanvasAgentSuggestion, reviewed uint64) (uint64, error) {
	if reviewed > project.Revision {
		return 0, ErrRevisionConflict
	}
	var changes []CanvasCollaborationChange
	if err := json.Unmarshal(item.Changes, &changes); err != nil {
		return 0, err
	}
	if err := checkAgentSuggestionFields(tx, item.CanvasID, reviewed, changes); err != nil {
		return 0, err
	}
	digest := sha256.Sum256([]byte("apply-suggestion/" + item.ID))
	op := hex.EncodeToString(digest[:])
	batch := CanvasCollaborationBatch{Epoch: item.Epoch, OpID: op, BaseRevision: reviewed, Changes: changes}
	receipt := model.CanvasCollaborationReceipt{CanvasID: item.CanvasID, ActorID: item.ActorID, OpID: op, RequestHash: op}
	result, err := applyCollaborationBatch(tx, project, batch, receipt, collaborationImports{})
	if err != nil {
		return 0, err
	}
	if len(result.Conflicts) > 0 {
		return 0, ErrRevisionConflict
	}
	return result.Revision, nil
}

func checkAgentSuggestionFields(tx *gorm.DB, canvas, reviewed uint64, changes []CanvasCollaborationChange) error {
	records, err := collaborationRecordIndex(tx, canvas, changes)
	if err != nil {
		return err
	}
	for _, change := range changes {
		record := records[[2]string{change.Kind, change.ID}]
		fields, err := suggestionRecordFields(record, change.RecordBase)
		if err != nil {
			return err
		}
		if fields == nil {
			return ErrRevisionConflict
		}
		for field := range change.Fields {
			if fields.editConflict(change, field, reviewed) != nil {
				return ErrRevisionConflict
			}
		}
	}
	return nil
}
