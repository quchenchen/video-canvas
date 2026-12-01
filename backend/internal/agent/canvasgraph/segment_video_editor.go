package canvasgraph

import (
	"crypto/sha256"
	"fmt"
	"slices"
	"strings"
)

// 同一版仅导入一次，保留用户随后在画布改的提示词和连线。旧节点按上次写入的模型正文识别。
func syncVideoEditor(g *Graph, n Node, v SegmentVideo, binding map[string]any) {
	if str(binding["editorTask"]) == v.EditorTask {
		return
	}
	params, _ := n.Data()["params"].(map[string]any)
	current := str(params["prompt"])
	compiled := str(v.Params["prompt"])
	previousHash := str(binding["promptHash"])
	binding["editorTask"] = v.EditorTask
	if previousHash != "" && previousHash != videoPromptHash(current) {
		return
	}
	if previousHash == "" && current != "" && current != compiled && current != v.EditorPrompt {
		return
	}
	prompt := v.EditorPrompt
	refs := slices.Clone(v.Refs)
	board := FindBoard(g, v.SegmentID)
	if board != nil && referencesBoard(board, v.ReferenceImages) {
		refs = append([]string{board.ID()}, refs...)
		token := "@[故事板](" + board.ID() + ")"
		for _, lead := range []string{"图片1是本段的分镜宫格图", "Image 1 is the storyboard grid"} {
			if strings.HasPrefix(prompt, lead) {
				prompt = token + strings.TrimPrefix(strings.TrimPrefix(prompt, "图片1"), "Image 1")
				break
			}
		}
	}
	setPrompt(n, prompt)
	binding["promptHash"] = videoPromptHash(prompt)
	syncVideoReferences(g, n, v.SegmentID, refs)
}

func videoPromptHash(prompt string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(prompt))) }

func referencesBoard(n Node, images []any) bool {
	return slices.ContainsFunc(images, func(image any) bool { return HasBoardOutput(n, fmt.Sprint(image)) })
}

// 用真实上游节点接入画布的参考素材条。连线已经提供的素材从手动参数里移除，避免断开后仍提交旧图。
func syncVideoReferences(g *Graph, n Node, segment string, refs []string) {
	prefix := "video-ref_" + segment + "_"
	g.Edges = slices.DeleteFunc(g.Edges, func(e Edge) bool {
		return e.Target() == n.ID() && (strings.HasPrefix(e.ID(), prefix) || e.ID() == "board-video_"+segment)
	})
	assets := map[string]bool{}
	for _, id := range refs {
		source := g.Node(id)
		if source == nil || source.IsGroup() || id == n.ID() {
			continue
		}
		if !g.hasEdge(id, n.ID()) {
			g.Edges = append(g.Edges, Edge{"id": prefix + id, "source": id, "target": n.ID(), "type": "animatedSvgEdge", "data": map[string]any{"duration": float64(2), "shape": "sweep", "repeat": "indefinite"}})
		}
		collectVideoSourceAssets(assets, source)
	}
	params, _ := n.Data()["params"].(map[string]any)
	for _, field := range []string{"images", "videos", "audios"} {
		ids, ok := params[field].([]any)
		if !ok {
			continue
		}
		kept := slices.DeleteFunc(ids, func(id any) bool { return assets[fmt.Sprint(id)] })
		if len(kept) == 0 {
			delete(params, field)
		} else {
			params[field] = kept
		}
	}
}

func collectVideoSourceAssets(assets map[string]bool, source Node) {
	data := source.Data()
	assets[str(data["assetId"])] = true
	character, _ := data["character"].(map[string]any)
	voice, _ := character["voice"].(map[string]any)
	assets[str(voice["assetId"])] = true
	extras, _ := character["extras"].([]any)
	for _, item := range extras {
		extra, _ := item.(map[string]any)
		assets[str(extra["assetId"])] = true
	}
}
