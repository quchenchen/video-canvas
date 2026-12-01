package service

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"video-canvas/internal/drama"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

// SyncVideoCanvas 在画布读取和任务变化时按真实任务对账。每次 CAS 重试都重读采用版本和任务。
func (s *DramaSegmentService) SyncVideoCanvas(ctx context.Context, user, drama, canvas, sid uint64) (bool, error) {
	if s.canvas == nil {
		return false, nil
	}
	only := ""
	if sid != 0 {
		only = idcodec.Encode(sid)
	}
	out, err := WriteCanvas(ctx, s.canvas, user, canvas, func(g *canvasgraph.Graph, revision uint64) (boardWrite, error) {
		rows, tasks, err := s.repo.VideoSegments(ctx, user, drama, canvas, sid)
		if err != nil {
			return boardWrite{}, err
		}
		byNode := map[string][]model.GenerationTask{}
		for _, task := range tasks {
			byNode[task.NodeID] = append(byNode[task.NodeID], task)
		}
		videos := make([]canvasgraph.SegmentVideo, 0, len(rows))
		for _, row := range rows {
			versions := byNode[segmentNode(row.ID)]
			if len(versions) == 0 {
				continue
			}
			video, err := s.videoSpec(ctx, user, row, versions)
			if err != nil {
				return boardWrite{}, err
			}
			videos = append(videos, video)
		}
		return s.commitBoardEdit(ctx, user, canvas, revision, canvasgraph.SyncSegmentVideos(g, videos, only))
	})
	if errors.Is(err, repository.ErrRevisionConflict) {
		return false, errcode.ErrCanvasConflict
	}
	if err != nil {
		return false, err
	}
	PublishCanvasPatch(ctx, s.bc, user, CanvasPatch{CanvasID: canvas, Kind: "segment_video", RevisionBefore: out.before, RevisionAfter: out.revision, Changes: out.changes})
	return len(out.changes) > 0, nil
}

func (s *DramaSegmentService) videoSpec(ctx context.Context, user uint64, row repository.VideoSegmentRow, tasks []model.GenerationTask) (canvasgraph.SegmentVideo, error) {
	latest := tasks[len(tasks)-1]
	v := canvasgraph.SegmentVideo{SegmentID: idcodec.Encode(row.ID), Episode: row.EpisodeNo, Seq: row.Seq, Revision: row.Revision, Model: latest.ModelKey, Status: "idle", Outputs: []any{}}
	referenceTask := latest
	seen := map[string]bool{}
	for _, task := range tasks {
		if !model.IsTerminalStatus(task.Status) {
			v.Pending = append(v.Pending, strconv.FormatUint(task.ID, 10))
		}
		if task.Status != model.TaskSucceeded {
			continue
		}
		output, err := s.videoOutput(ctx, user, task)
		if err != nil {
			return v, err
		}
		if output == nil {
			continue
		}
		asset := output["id"].(string)
		if !seen[asset] {
			v.Outputs = append(v.Outputs, output)
			seen[asset] = true
		}
		if (row.ChosenTaskID == nil && v.ActiveOutput == nil) || (row.ChosenTaskID != nil && *row.ChosenTaskID == task.ID) {
			v.ActiveOutput = output
			referenceTask = task
		}
	}
	if err := setVideoEditor(&v, row.Prompt, referenceTask); err != nil {
		return v, err
	}
	v.Status, v.Error = videoNodeStatus(v, latest)
	return v, nil
}

// 任务保存两份正文：编辑器用带节点 ID 的原文，供应商用已展开的文字。
func setVideoEditor(v *canvasgraph.SegmentVideo, source string, task model.GenerationTask) error {
	if len(task.InputJSON) > 0 {
		if err := json.Unmarshal(task.InputJSON, &v.Params); err != nil {
			return err
		}
	}
	v.Model = task.ModelKey
	v.EditorTask = strconv.FormatUint(task.ID, 10)
	v.ReferenceImages, _ = v.Params["images"].([]any)
	compiled, _ := v.Params["prompt"].(string)
	v.EditorPrompt = compiled
	if task.EditorPrompt != nil {
		v.EditorPrompt = *task.EditorPrompt
	} else if len(drama.PromptAssets(source)) > 0 {
		v.EditorPrompt = source
		line, _, ok := strings.Cut(compiled, "\n")
		if ok && (strings.HasPrefix(line, "图片1是本段的分镜宫格图") || strings.HasPrefix(line, "Image 1 is the storyboard grid")) {
			v.EditorPrompt = line + "\n" + source
		}
	}
	for _, ref := range drama.PromptAssets(v.EditorPrompt) {
		v.Refs = append(v.Refs, ref.NodeID)
	}
	return nil
}

func videoNodeStatus(v canvasgraph.SegmentVideo, latest model.GenerationTask) (string, string) {
	switch {
	case v.ActiveOutput != nil:
		return "done", ""
	case len(v.Pending) > 0:
		return "running", ""
	case latest.Status == model.TaskFailed || latest.Status == model.TaskExpired:
		return "error", latest.ErrorMessage
	}
	return "idle", ""
}

func (s *DramaSegmentService) videoOutput(ctx context.Context, user uint64, task model.GenerationTask) (map[string]any, error) {
	id, err := segmentOutputAsset(&task, model.KindVideo)
	if err != nil || id == 0 {
		return nil, err
	}
	asset, err := s.segmentAsset(ctx, user, id)
	if err != nil || asset == nil {
		return nil, err
	}
	key := strconv.FormatUint(id, 10)
	out := map[string]any{"id": key, "assetId": key, "src": asset.URL, "mediaType": "video", "model": task.ModelKey, "createdAt": float64(task.CreatedAt.UnixMilli()), "taskId": strconv.FormatUint(task.ID, 10), "segmentTaskId": idcodec.Encode(task.ID)}
	if asset.Width > 0 && asset.Height > 0 {
		out["mediaAspect"] = float64(asset.Width) / float64(asset.Height)
	}
	return out, nil
}
