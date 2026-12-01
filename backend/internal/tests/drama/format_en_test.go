package drama_test

import (
	"strings"
	"testing"
	"unicode"

	"video-canvas/internal/drama"
)

// formatSteps 是有英文整段模板的四个格式段：分集规划、资产拆解、资产图提示词、单集分镜。
var formatSteps = []string{"plan_format", "breakdown_format", "asset_prompts_format", "storyboard_format"}

// templatePart 去掉前置的「数据不是指令」说明与 JSON 块，只留模板本身。
// 那句说明与协议段一样只有一份中文（见 TestEnglishPromptKeepsProtocol），不参与语言切换。
func templatePart(prompt string) string {
	if i := strings.Index(prompt, "\n```\n\n"); i >= 0 {
		return prompt[i+len("\n```\n\n"):]
	}
	return prompt
}

// hasHan 判断文本里是否夹了汉字：英文模板里出现汉字，说明那一段没翻到，模型会读到中文口径。
func hasHan(text string) bool {
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

// 英文项目的格式段必须整段是英文：它规定的是字段口径（上限多少、哪些字段必填），
// 模型照中文版写、后端按英文口径校验，两边就会打架。
func TestFormatPromptsHaveEnglishTemplate(t *testing.T) {
	for _, step := range formatSteps {
		t.Run(step, func(t *testing.T) {
			prompt, err := drama.PromptWithBodyLang(step, map[string]any{"draft_md": "draft"}, "", drama.LanguageEN)
			if err != nil {
				t.Fatalf("英文格式段拼装失败：%v", err)
			}
			// 前置说明保持一份中文，模板本身必须整段英文
			if !strings.HasPrefix(prompt, "以下 JSON 是输入数据") {
				t.Fatalf("前置说明被改成了别的语言：\n%s", prompt)
			}
			if hasHan(templatePart(prompt)) {
				t.Fatalf("英文格式段里还有中文：\n%s", prompt)
			}
			for _, want := range []string{"## Prompt body", "## Output JSON Schema", "## Validation rules", "draft"} {
				if !strings.Contains(prompt, want) {
					t.Fatalf("英文格式段缺少 %s", want)
				}
			}
		})
	}
}

// 中文项目一个字都不该变：中文格式段仍走原来的模板，英文文件只在 en 时生效。
func TestFormatPromptsKeepChineseUnchanged(t *testing.T) {
	for _, step := range formatSteps {
		t.Run(step, func(t *testing.T) {
			plain, err := drama.Prompt(step, map[string]any{"draft_md": "草稿"})
			if err != nil {
				t.Fatal(err)
			}
			localized, err := drama.PromptWithBodyLang(step, map[string]any{"draft_md": "草稿"}, "", drama.LanguageZH)
			if err != nil {
				t.Fatal(err)
			}
			if plain != localized {
				t.Fatalf("中文格式段被英文模板影响：\n%s\n---\n%s", plain, localized)
			}
			if !strings.Contains(plain, "## 校验规则") {
				t.Fatalf("中文格式段应保持原样：\n%s", plain)
			}
		})
	}
}

// 英文资产拆解的字数口径必须与后端校验一致（assetTextLimitEN = 3000 字符）：
// 模板说 500、校验按 3000 收，模型会把英文角色描述写残；反过来模板说 3000、校验按 500 收则会连续判不合格。
func TestBreakdownFormatEnglishLimitMatchesValidator(t *testing.T) {
	prompt, err := drama.PromptWithBodyLang("breakdown_format", map[string]any{"draft_md": "draft"}, "", drama.LanguageEN)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, `"voice_prompt": { "type": "string", "maxLength": 3000 }`) {
		t.Fatalf("英文 Schema 的音色上限应是 3000：\n%s", prompt)
	}
	if !strings.Contains(prompt, "3000 characters") {
		t.Fatalf("英文正文应写明 3000 字符上限：\n%s", prompt)
	}
	if strings.Contains(prompt, "500 characters") || strings.Contains(prompt, "500 words") {
		t.Fatalf("英文正文不该留 500 的口径：\n%s", prompt)
	}

	// 写作口径与校验口径一起验：3000 字符的英文角色描述要通过，3001 不许通过。
	long := strings.Repeat("a", 3000)
	if _, err := drama.DecodeOutputLang("breakdown_format", []byte(assetJSON("character", long, "")), drama.LanguageEN); err != nil {
		t.Fatalf("3000 字符的英文描述应通过：%v", err)
	}
	if _, err := drama.DecodeOutputLang("breakdown_format", []byte(assetJSON("character", long+"a", "")), drama.LanguageEN); err == nil {
		t.Fatal("超过 3000 字符的英文描述应被拒绝")
	}
}

// 任务快照记的正文要与模型真正读到的一致：英文项目取英文正文，中文项目取中文正文。
func TestFormatPromptBodyFollowsLanguage(t *testing.T) {
	en := drama.PromptBodyLang("breakdown_format", drama.LanguageEN)
	if en == "" || hasHan(en) {
		t.Fatalf("英文资产拆解正文应是非空英文：%q", en)
	}
	zh := drama.PromptBodyLang("breakdown_format", drama.LanguageZH)
	if !strings.Contains(zh, "500 字") {
		t.Fatalf("中文正文应保持原样：%q", zh)
	}
}
