package service

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"go.uber.org/zap"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/pkg/ws"
	"video-canvas/internal/repository"
)

// DramaScriptCanvas 将现有剧本投影成可用于下游引用的文本节点；保存始终走原剧本接口。
type DramaScriptCanvas struct {
	source DramaRepo
	canvas DramaCanvasRepo
	bc     ws.Broadcaster
}

// NewDramaScriptCanvas 组装剧本来源、画布仓储与实时推送。
func NewDramaScriptCanvas(source DramaRepo, canvas DramaCanvasRepo, bc ws.Broadcaster) *DramaScriptCanvas {
	return &DramaScriptCanvas{source, canvas, bc}
}

// Sync 按画布 revision 重读文稿，避免旧请求覆盖新对白或用户移动过的节点。
func (s *DramaScriptCanvas) Sync(ctx context.Context, user, drama, canvas uint64) (bool, error) {
	out, err := WriteCanvas(ctx, s.canvas, user, canvas, func(g *canvasgraph.Graph, rev uint64) (nodeWrite, error) {
		out := nodeWrite{before: rev, revision: rev}
		docs, err := s.documents(ctx, user, drama, canvas)
		if err != nil {
			return out, err
		}
		res := canvasgraph.SyncScriptDocuments(g, docs)
		out.changes = res.Changes
		if len(res.Changes) == 0 {
			return out, nil
		}
		err = s.canvas.WithTx(ctx, func(tx repository.DramaCanvasTx) error {
			var e error
			out.revision, e = commitCanvas(ctx, tx, user, canvas, rev, res.Graph, res.Changes)
			return e
		})
		return out, err
	})
	if errors.Is(err, repository.ErrRevisionConflict) {
		return false, errcode.ErrCanvasConflict
	}
	if err != nil {
		return false, err
	}
	PublishCanvasPatch(ctx, s.bc, user, CanvasPatch{CanvasID: canvas, Kind: "script_documents", RevisionBefore: out.before, RevisionAfter: out.revision, Changes: out.changes})
	return len(out.changes) > 0, nil
}

func (s *DramaScriptCanvas) documents(ctx context.Context, user, id, canvas uint64) ([]canvasgraph.ScriptDocument, error) {
	var docs []canvasgraph.ScriptDocument
	err := s.source.WithTx(ctx, func(tx repository.DramaTx) error {
		p, err := tx.Project(ctx, user, id, true)
		if err != nil {
			return err
		}
		if p.CanvasID != canvas {
			return errcode.ErrCanvasNotFound
		}
		eps, err := tx.Episodes(ctx, user, id)
		if err != nil {
			return err
		}
		people, err := tx.ScriptCharacters(ctx, user, id)
		if err != nil {
			return err
		}
		places, err := tx.ScriptLocations(ctx, user, id)
		if err != nil {
			return err
		}
		scenes, err := tx.ScriptSceneHeadings(ctx, user, id)
		if err != nil {
			return err
		}
		docs = scriptDocuments(p, eps, people, places, scenes)
		return nil
	})
	return docs, err
}

func scriptDocuments(p *model.DramaProject, eps []model.DramaEpisode, people []model.DramaScriptCharacter, places []model.DramaScriptLocation, scenes []model.DramaScene) []canvasgraph.ScriptDocument {
	var docs []canvasgraph.ScriptDocument
	add := func(key, label, body string) {
		if strings.TrimSpace(body) != "" {
			docs = append(docs, canvasgraph.ScriptDocument{Key: key, Doc: key, Label: label, Text: body})
		}
	}
	add("outline", "故事大纲", p.OutlineMD)
	var names []string
	for _, person := range people {
		names = append(names, strings.TrimSpace("### "+person.Name+"\n"+person.Note))
	}
	bios := strings.Join(names, "\n\n")
	if bios == "" {
		bios = p.CharactersMD
	}
	add("characters", "剧本人物", bios)
	names = nil
	for _, place := range places {
		names = append(names, strings.TrimSpace("### "+place.Name+"\n"+place.Note))
	}
	add("locations", "剧本地点", strings.Join(names, "\n\n"))
	byEpisode := map[uint64][]model.DramaScene{}
	for _, sc := range scenes {
		byEpisode[sc.EpisodeID] = append(byEpisode[sc.EpisodeID], sc)
	}
	for _, ep := range eps {
		if strings.TrimSpace(ep.ScriptMD) == "" {
			continue
		}
		doc := canvasgraph.ScriptDocument{Key: idcodec.Encode(ep.ID), Doc: "episode", Episode: ep.No, Label: fmt.Sprintf("第 %d 集 · %s", ep.No, ep.Title), Text: ep.ScriptMD, Locked: ep.LockedAt != nil}
		single := sceneDocuments(&doc, byEpisode[ep.ID])
		docs = append(docs, doc)
		docs = append(docs, single...)
	}
	return docs
}

// 正文已经保存。画布若持续冲突，下一次打开会重新对账。
func (s *DramaService) refreshScriptCanvas(ctx context.Context, user, id uint64) {
	if s.scriptCanvas == nil {
		return
	}
	p, err := s.repo.Project(ctx, user, id, false)
	if err == nil {
		_, err = s.scriptCanvas.Sync(ctx, user, id, p.CanvasID)
	}
	if err != nil {
		logger.Warn("同步剧本画布失败", zap.Uint64("drama_id", id), zap.Error(err))
	}
}

// 对照渲染正文的场号和结构化目录。无法可靠匹配的旧正文仍完整保留在分集卡。
var scriptHeading = regexp.MustCompile(`^([0-9]+)-([0-9]+)(?: |$)`)

func sceneDocuments(doc *canvasgraph.ScriptDocument, scenes []model.DramaScene) []canvasgraph.ScriptDocument {
	lines := strings.Split(doc.Text, "\n")
	var starts []int
	for i, line := range lines {
		match := scriptHeading.FindStringSubmatch(line)
		if match != nil && match[2] == fmt.Sprint(len(starts)+1) {
			starts = append(starts, i)
		}
	}
	if len(starts) != len(scenes) {
		return nil
	}
	starts = append(starts, len(lines))
	var result []canvasgraph.ScriptDocument
	for i, sc := range scenes {
		key := idcodec.Encode(sc.ID)
		label := fmt.Sprintf("第 %d 场 · %s", i+1, sc.Title)
		if sc.Title == "" {
			label = lines[starts[i]]
		}
		doc.Sections = append(doc.Sections, map[string]any{"key": key, "label": label, "start": float64(starts[i]), "end": float64(starts[i+1])})
		result = append(result, canvasgraph.ScriptDocument{Key: "scene_" + key, Doc: "episode", Scene: key, Episode: doc.Episode, Locked: doc.Locked, Optional: true, Label: label, Text: strings.TrimSpace(strings.Join(lines[starts[i]:starts[i+1]], "\n"))})
	}
	return result
}
