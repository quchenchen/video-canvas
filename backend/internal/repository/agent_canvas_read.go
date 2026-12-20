package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// RecordCanvasReads 记录已返回详情的节点与快照版本，乱序完成的读取不会降低版本。
func (r *AgentRepository) RecordCanvasReads(ctx context.Context, rows []model.AgentCanvasRead) error {
	if len(rows) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "user_id"}, {Name: "canvas_id"}, {Name: "session_id"}, {Name: "run_id"}, {Name: "node_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"read_revision": gorm.Expr("GREATEST(agent_canvas_reads.read_revision, EXCLUDED.read_revision)"),
		}),
	}).Create(&rows).Error
}

// ListCanvasReads 按用户、画布、会话、运行查询已读节点 id；没有记录返回空列表，数据库错误原样返回。
func (r *AgentRepository) ListCanvasReads(ctx context.Context, run *model.AgentRun) ([]string, error) {
	var ids []string
	err := r.db.WithContext(ctx).Model(&model.AgentCanvasRead{}).
		Where("user_id = ? AND canvas_id = ? AND session_id = ? AND run_id = ?", run.UserID, run.CanvasID, run.SessionID, run.ID).
		Pluck("node_id", &ids).Error
	return ids, err
}

// insertCanvasReads 支持独立读取和画布写入事务共用的幂等插入；空列表不访问数据库。
func insertCanvasReads(db *gorm.DB, rows []model.AgentCanvasRead) error {
	if len(rows) == 0 {
		return nil
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
}

// AgentCanvasContentConflict describes the fields that need a fresh detail read.
type AgentCanvasContentConflict struct {
	Fields       []CanvasCollaborationConflict
	SuggestionID string
}

func (e *AgentCanvasContentConflict) Error() string {
	fields := make([]string, 0, len(e.Fields))
	for _, conflict := range e.Fields {
		fields = append(fields, fmt.Sprintf("%s/%s（版本 %d）", conflict.ID, conflict.Field, conflict.Revision))
	}
	message := "本批操作没有生效：" + strings.Join(fields, "、") + " 已变化或缺少已读版本。"
	if e.SuggestionID != "" {
		return message + "本批字段改动已保存为协作建议，等待用户比较和确认。建议编号：" + e.SuggestionID
	}
	return message + "请调用 canvas_get_state 重读节点，再比较当前内容并重新决定修改"
}

func agentContentField(field string) bool {
	switch field {
	case "data.prompt", "data.text", "data.label", "data.model", "data.params", "data.character", "data.storyboard", "data.color", "data.labelColor", "data.stage3d":
		return true
	default:
		return false
	}
}

func agentReadScope(tx *gorm.DB, in CommitInput) *gorm.DB {
	return tx.Model(&model.AgentCanvasRead{}).Where("user_id = ? AND canvas_id = ? AND session_id = ? AND run_id = ?",
		in.UserID, in.CanvasID, in.AgentSessionID, in.Mutation.RunID)
}

func setAgentContentFieldBases(tx *gorm.DB, in CommitInput, changes []CanvasCollaborationChange) error {
	for index := range changes {
		change := &changes[index]
		if !agentHasContentFields(*change) {
			continue
		}
		var read model.AgentCanvasRead
		if err := agentReadScope(tx, in).Where("node_id = ?", change.ID).Find(&read).Error; err != nil {
			return err
		}
		if err := setAgentReadFieldBases(change, read); err != nil {
			return err
		}
	}
	return nil
}

func agentHasContentFields(change CanvasCollaborationChange) bool {
	for field := range change.Fields {
		if agentContentField(field) {
			return true
		}
	}
	return false
}

func setAgentReadFieldBases(change *CanvasCollaborationChange, read model.AgentCanvasRead) error {
	var own map[string]uint64
	if read.OwnFieldVersions != "" {
		if err := json.Unmarshal([]byte(read.OwnFieldVersions), &own); err != nil {
			return err
		}
	}
	change.FieldBases = make(map[string]uint64)
	for field := range change.Fields {
		if !agentContentField(field) {
			continue
		}
		base := max(read.ReadRevision, own[field])
		if base == 0 {
			return &AgentCanvasContentConflict{Fields: []CanvasCollaborationConflict{{Kind: change.Kind, ID: change.ID, Field: field}}}
		}
		change.FieldBases[field] = base
	}
	return nil
}

func recordAgentContentFieldVersions(tx *gorm.DB, in CommitInput, result *CanvasCollaborationCommit) error {
	for _, change := range result.Changes {
		versions := make(map[string]uint64)
		for field := range change.Fields {
			if agentContentField(field) {
				versions[field] = result.Revision
			}
		}
		if len(versions) == 0 {
			continue
		}
		raw, err := json.Marshal(versions)
		if err != nil {
			return err
		}
		if err := agentReadScope(tx, in).Where("node_id = ?", change.ID).
			UpdateColumn("own_field_versions", gorm.Expr("own_field_versions || CAST(? AS jsonb)", string(raw))).Error; err != nil {
			return err
		}
	}
	return nil
}
