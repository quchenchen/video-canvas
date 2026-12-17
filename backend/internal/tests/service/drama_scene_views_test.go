package service_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/llmgateway"
	"video-canvas/internal/model"
)

// scene_views 的创作段标题与 asset_prompts 不同，用标题区分这次调用走的是哪一套模板。
const (
	sceneViewsHeading     = "# 场景模板提示词创作"
	assetPromptsHeading   = "# 资产图提示词创作"
	customSceneMarker     = "自写场景模板：主视图加平面图"
	customAssetMarker     = "自写资产模板：角色四视图"
	sceneNodeID           = "node-村口"
	characterNodeID       = "node-苏晚"
	propNodeID            = "node-钥匙"
	sceneAssetDescription = "村口夜戏，空间布局固定"
)

// sceneFakeModel 让拆解按测试需要的资产类型作答，提示词调用复用 dramaFakeModel 按 node_id 回填。
func sceneFakeModel(assets []drama.Asset) (*dramaFakeModel, func(context.Context, string) (*llmgateway.Result, error)) {
	base := &dramaFakeModel{}
	raw, _ := json.Marshal(drama.BreakdownOutput{Assets: assets})
	respond := func(ctx context.Context, prompt string) (*llmgateway.Result, error) {
		if strings.Contains(prompt, `"node_id"`) {
			return base.respond(ctx, prompt)
		}
		if strings.Contains(prompt, `"episode_numbers"`) || strings.Contains(prompt, "第1集正文") {
			return &llmgateway.Result{Text: string(raw)}, nil
		}
		return base.respond(ctx, prompt)
	}
	return base, respond
}

// runSceneBreakdown 用给定项目提示词设置和拆解资产跑一次单集拆解，返回发出的全部提示词。
func runSceneBreakdown(t *testing.T, assets []drama.Asset, settings string) []string {
	t.Helper()
	r := newDramaMemory()
	r.project.Ratio = "9:16"
	if settings != "" {
		r.project.PromptSettings = []byte(settings)
	}
	dramaAddEpisode(r, 1, "第1集正文")
	c := &dramaPipelineCanvas{mem: r}
	_, respond := sceneFakeModel(assets)
	e := &dramaTextStreamer{respond: respond}
	s, _ := dramaTestService(r, e, c)
	j, err := s.CreateJob(context.Background(), 7, 1, &model.DramaJobReq{Step: "breakdown", Episodes: []int{1}})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.HandleDrama(context.Background(), 7, 1, uint64(j.ID)); err != nil {
		t.Fatal(err)
	}
	if got := r.jobs[0]; got.Status != "succeeded" {
		t.Fatalf("拆解应成功：%s %d %q", got.Status, got.ErrorCode, got.ErrorMessage)
	}
	return e.prompts
}

func creativePrompts(prompts []string) (scene, asset []string) {
	for _, prompt := range prompts {
		if strings.Contains(prompt, sceneViewsHeading) {
			scene = append(scene, prompt)
		}
		if strings.Contains(prompt, assetPromptsHeading) {
			asset = append(asset, prompt)
		}
	}
	return scene, asset
}

// 场景资产单独走 scene_views，角色与道具走 asset_prompts；两组各自带自己的节点，不互相带入。
func TestDramaBreakdownRoutesAssetPromptsByType(t *testing.T) {
	character := drama.Asset{Type: "character", Name: "苏晚", Aliases: []string{}, Episodes: []int{1}, Description: "女主"}
	prop := drama.Asset{Type: "prop", Name: "钥匙", Aliases: []string{}, Episodes: []int{1}, Description: "铜钥匙"}
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}

	t.Run("只有角色道具时不调用场景模板", func(t *testing.T) {
		scenePrompts, assetPrompts := creativePrompts(runSceneBreakdown(t, []drama.Asset{character, prop}, ""))
		if len(scenePrompts) != 0 || len(assetPrompts) != 1 {
			t.Fatalf("只应走资产图提示词：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(assetPrompts[0], characterNodeID) || !strings.Contains(assetPrompts[0], propNodeID) || strings.Contains(assetPrompts[0], sceneNodeID) {
			t.Fatalf("资产图提示词应只带角色与道具节点：%s", assetPrompts[0])
		}
	})

	t.Run("只有场景时只走场景模板", func(t *testing.T) {
		scenePrompts, assetPrompts := creativePrompts(runSceneBreakdown(t, []drama.Asset{scene}, ""))
		if len(scenePrompts) != 1 || len(assetPrompts) != 0 {
			t.Fatalf("只应走场景模板：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(scenePrompts[0], sceneNodeID) || strings.Contains(scenePrompts[0], characterNodeID) {
			t.Fatalf("场景模板应只带场景节点：%s", scenePrompts[0])
		}
		if !strings.Contains(scenePrompts[0], "空间地图") || !strings.Contains(scenePrompts[0], "反向 180°") {
			t.Fatalf("场景模板应包含空间地图与辅助视图要求：%s", scenePrompts[0])
		}
	})

	t.Run("混合资产分两组各自写回", func(t *testing.T) {
		prompts := runSceneBreakdown(t, []drama.Asset{character, prop, scene}, "")
		scenePrompts, assetPrompts := creativePrompts(prompts)
		if len(scenePrompts) != 1 || len(assetPrompts) != 1 {
			t.Fatalf("场景与角色道具应各调用一次：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(scenePrompts[0], sceneNodeID) || strings.Contains(scenePrompts[0], characterNodeID) || strings.Contains(scenePrompts[0], propNodeID) {
			t.Fatalf("场景模板不应带入角色与道具节点：%s", scenePrompts[0])
		}
		if strings.Contains(assetPrompts[0], sceneNodeID) || !strings.Contains(assetPrompts[0], characterNodeID) || !strings.Contains(assetPrompts[0], propNodeID) {
			t.Fatalf("资产图提示词不应带入场景节点：%s", assetPrompts[0])
		}
		// 两组分别调用格式段整理，格式段输入只含各自节点
		formatCalls := 0
		for _, prompt := range prompts {
			if strings.Contains(prompt, `"draft_md"`) && strings.Contains(prompt, "资产图提示词格式化") {
				formatCalls++
				if strings.Contains(prompt, sceneNodeID) && strings.Contains(prompt, characterNodeID) {
					t.Fatalf("格式段不应把两组节点混在一起：%s", prompt)
				}
			}
		}
		if formatCalls != 2 {
			t.Fatalf("两组应各调用一次格式段，实际 %d", formatCalls)
		}
	})
}

// 项目里选了「我的 · 场景模板」时拆解写场景提示词要用它，且不影响角色道具那一组。
func TestDramaBreakdownUsesSceneViewsSetting(t *testing.T) {
	character := drama.Asset{Type: "character", Name: "苏晚", Aliases: []string{}, Episodes: []int{1}, Description: "女主"}
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}
	settings := `{
		"asset_prompts":{"source":"mine","id":3,"label":"我的 · 资产","bodies":{"asset_prompts":"` + customAssetMarker + `"}},
		"scene_views":{"source":"mine","id":4,"label":"我的 · 场景","bodies":{"scene_views":"` + customSceneMarker + `"}}
	}`
	prompts := runSceneBreakdown(t, []drama.Asset{character, scene}, settings)
	scenePrompts, assetPrompts := creativePrompts(prompts)
	if len(scenePrompts) != 1 || len(assetPrompts) != 1 {
		t.Fatalf("场景与角色应各调用一次：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
	}
	if !strings.Contains(scenePrompts[0], customSceneMarker) || strings.Contains(scenePrompts[0], customAssetMarker) || strings.Contains(scenePrompts[0], "空间地图（正交俯视") {
		t.Fatalf("场景调用应使用场景模板的自定义正文：%s", scenePrompts[0])
	}
	if !strings.Contains(assetPrompts[0], customAssetMarker) || strings.Contains(assetPrompts[0], customSceneMarker) {
		t.Fatalf("资产图调用应使用资产图提示词的自定义正文：%s", assetPrompts[0])
	}
}

// 旧项目的提示词快照里没有 scene_views 时按内置场景模板兜底，不因为多了一个环节就失败。
func TestDramaBreakdownSceneViewsFallsBackToBuiltinForLegacySettings(t *testing.T) {
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}
	settings := `{"asset_prompts":{"source":"mine","id":3,"label":"我的 · 构图","bodies":{"asset_prompts":"旧项目资产模板"}}}`
	prompts := runSceneBreakdown(t, []drama.Asset{scene}, settings)
	scenePrompts, assetPrompts := creativePrompts(prompts)
	if len(scenePrompts) != 1 || len(assetPrompts) != 0 {
		t.Fatalf("旧项目场景也应走内置场景模板：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
	}
	if !strings.Contains(scenePrompts[0], sceneViewsHeading) || strings.Contains(scenePrompts[0], "旧项目资产模板") {
		t.Fatalf("旧项目缺 scene_views 快照时应回落内置场景模板：%s", scenePrompts[0])
	}
}
