package repository

import (
	"context"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
)

// VideoSegmentRow 给画布投影提供片段的归属、顺序和当前采用。
type VideoSegmentRow struct {
	ID             uint64
	EpisodeNo, Seq int
	Prompt         string
	Revision       int64
	ChosenTaskID   *uint64
}

// VideoSegments 按项目批量读片段和版本。sid 非零时只读发生变化的一段。
func (r *DramaRepository) VideoSegments(ctx context.Context, user, drama, canvas, sid uint64) ([]VideoSegmentRow, []model.GenerationTask, error) {
	db := r.db.WithContext(ctx)
	q := db.Model(&model.DramaSegment{}).Select("drama_segments.id, drama_segments.prompt, e.no AS episode_no, drama_segments.seq, drama_segments.revision, drama_segments.chosen_task_id").
		Joins("JOIN drama_episodes e ON e.id = drama_segments.episode_id AND e.deleted_at IS NULL AND e.user_id = drama_segments.user_id").
		Where("drama_segments.user_id = ? AND e.drama_id = ?", user, drama)
	if sid != 0 {
		q = q.Where("drama_segments.id = ?", sid)
	}
	var rows []VideoSegmentRow
	if err := q.Order("e.no, drama_segments.seq, drama_segments.id").Find(&rows).Error; err != nil || len(rows) == 0 {
		return rows, nil, err
	}
	nodes := make([]string, len(rows))
	for i, row := range rows {
		nodes[i] = "seg:" + idcodec.Encode(row.ID)
	}
	var tasks []model.GenerationTask
	err := db.Select("id,node_id,model_id,status,editor_prompt,input_json,output_json,error_message,created_at").Where("user_id = ? AND canvas_project_id = ? AND kind = ? AND is_test = false AND node_id IN ?", user, canvas, model.KindVideo, nodes).Order("created_at,id").Find(&tasks).Error
	return rows, tasks, err
}
