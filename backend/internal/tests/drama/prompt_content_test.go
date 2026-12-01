package drama_test

import (
	"strings"
	"testing"

	. "video-canvas/internal/drama"
)

// TestPromptContentRequirements 锁定内置提示词的关键质量要求，防止被改回小说腔或笼统写法。
func TestPromptContentRequirements(t *testing.T) {
	tests := []struct {
		step string
		want []string
	}{
		{"scripts", []string{"集尾钩子", "禁止小说式写法", "对白要口语化", "△", "场次标题行", "集号-场号 日/夜 内/外", "（OS）", "（VO）", "【闪回】", "【字幕：", "【本集完】",
			// 篇幅沿用原文口径，不引入无实测依据的字数公式；注水由「事件写完就停」拦。
			"篇幅与给定单集时长相称", "事件写完就停",
			// 场以「局面是否变化」判定，不再给场次数量指标——数量指标必然逼出拆场。
			"局面没变的段落并进上一场", "换地点、换时段",
			// 开场与结尾：短剧的留存全靠这两头。
			"开场数秒内就要给出钩子或冲突", "未完成状态",
			// 信息增量取代台词功能清单：只要场里没交付新事，写什么都没用。
			"影响后面怎么演",
			// 套话禁令：穷举会被近义词绕过，靠“能否说清做了什么”判掉。
			"指节泛白", "满身冷汗", "近义词",
			// 跨集衔接、桥段判据与台词口语感。
			"不要把上一集结尾重新演一遍", "本质是同一件事", "打断、半句、反问和语气词",
			// 命名一致性：下游资产拆解与分镜靠同名对齐，名字漂移会拆出重复资产。
			"资产拆解与分镜"}},
		{"breakdown", []string{"角色表、场景表、道具表", "变体划分", "别名", "群演", "复用", "跨集"}},
		{"asset_prompts", []string{"四视图设定图", "四画面不对称分栏", "胸部以上的正面平视特写", "严格90度侧面", "脚底对齐同一水平线", "正面", "背面", "空间格局图", "产品参考图", "纯净", "不出现人物", "未成年角色"}},
	}
	for _, tt := range tests {
		t.Run(tt.step, func(t *testing.T) {
			prompt, err := Prompt(tt.step, map[string]any{})
			if err != nil {
				t.Fatal(err)
			}
			for _, w := range tt.want {
				if !strings.Contains(prompt, w) {
					t.Errorf("%s 提示词缺少关键要求 %q", tt.step, w)
				}
			}
			for _, banned := range []string{"Seedance", "Minimax", "MiniMax"} {
				if strings.Contains(prompt, banned) {
					t.Errorf("%s 提示词不应出现平台名 %q", tt.step, banned)
				}
			}
		})
	}
}

// TestAssetPromptFourViewAdaptsRatio 角色四视图构图必须按剧集画幅分支：
// 横屏沿用不对称分栏，竖屏改成 2x2 四宫格，避免竖屏剧把横版四视图硬塞进窄画幅。
func TestAssetPromptFourViewAdaptsRatio(t *testing.T) {
	prompt, err := Prompt("asset_prompts", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{
		"宽大于高", "高大于宽", "2x2 四宫格", "四画面不对称分栏",
		"左上", "右上", "左下", "右下", "严格90度侧面", "背面",
	} {
		if !strings.Contains(prompt, w) {
			t.Errorf("资产图提示词的四视图构图缺少画幅分支关键要求 %q", w)
		}
	}
	// 正文不能出现「横屏 / 竖屏 / 横版 / 竖版」：asset_prompts_format 要求最终 prompt 删除版式写法，
	// 正文里教模型写这些词，整理时会被删掉，构图分支反而失效。
	for _, bad := range []string{"横屏", "竖屏", "横版", "竖版"} {
		if strings.Contains(prompt, bad) {
			t.Errorf("资产图提示词正文不该出现版式词 %q（格式段要求最终 prompt 不含版式写法）", bad)
		}
	}
}

// 英文项目走的是 body/asset_prompts.en.md 这份正文，中文修好不等于英文修好。
// 2026-12-01 实测：竖屏剧（9:16）的角色资产任务 prompt 仍是 left 40% / right 60% 横版构图，
// 因为英文正文只写了横版一种版式。
func TestAssetPromptENFourViewAdaptsRatio(t *testing.T) {
	body := PromptBodyLang("asset_prompts", "en")
	if strings.TrimSpace(body) == "" {
		t.Fatal("缺少英文版资产图正文")
	}
	for _, w := range []string{
		"wider than tall", "taller than wide", "2x2 four-grid", "asymmetric four-panel",
		"Top-left", "top-right", "bottom-left", "bottom-right", "90-degree profile",
	} {
		if !strings.Contains(body, w) {
			t.Errorf("英文资产图正文的四视图构图缺少画幅分支关键要求 %q", w)
		}
	}
	for _, bad := range []string{"landscape", "portrait"} {
		if strings.Contains(strings.ToLower(body), bad) {
			t.Errorf("英文正文不该出现版式词 %q（格式段要求 prompt 不得含版式写法）", bad)
		}
	}
}

// 拆解、资产图提示词、分镜的输入说明里要讲清人物设定和地点描述怎么用。
func TestPromptsMentionCharacterAndLocationSettings(t *testing.T) {
	for _, step := range []string{"breakdown", "asset_prompts", "storyboard"} {
		prompt, err := Prompt(step, map[string]any{})
		if err != nil {
			t.Fatal(err)
		}
		for _, w := range []string{"characters_md", "locations_md"} {
			if !strings.Contains(prompt, w) {
				t.Errorf("%s 提示词的输入说明缺少 %q", step, w)
			}
		}
	}
}
