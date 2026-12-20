package skills_test

import (
	"regexp"
	"strings"
	"testing"

	"video-canvas/internal/agent/prompts"
	"video-canvas/internal/agent/skills"
	agentsvc "video-canvas/internal/service/agent"
)

// toolRefPattern 匹配提示词和内置技能里像 Agent 工具名的标识。
// 新增工具名时同步扩展这里，否则拼错的工具名会从测试漏过。
var toolRefPattern = regexp.MustCompile(`\b(?:canvas_[a-z_]+|generate_media|task_get|plan_update|ask_user|model_list|skill_search|skill_read|web_search|web_fetch|drama_[a-z_]+|admin_[a-z_]+|show_card)\b`)

// TestToolReferencesExistInRegistry 防止提示词或内置技能继续引用未下发的工具（例如已下线的 canvas_compose）。
// 否定句（“不要调用 canvas_xxx”）不算可执行引用，跳过所在行。
func TestToolReferencesExistInRegistry(t *testing.T) {
	tools := make(map[string]bool)
	for _, name := range agentsvc.AllToolNames() {
		tools[name] = true
	}
	negativeLines := []string{"不调用", "不要调用", "绝不调用", "没有这个工具", "未注册", "不可用"}
	check := func(where, text string) {
		for _, line := range strings.Split(text, "\n") {
			negative := false
			for _, marker := range negativeLines {
				if strings.Contains(line, marker) {
					negative = true
					break
				}
			}
			if negative {
				continue
			}
			for _, ref := range toolRefPattern.FindAllString(line, -1) {
				if !tools[ref] {
					t.Errorf("%s 引用了未注册的工具 %q：%s", where, ref, line)
				}
			}
		}
	}
	for _, mode := range []string{"", "all", "script", "storyboard", "prompt", "drama"} {
		check("系统提示词 mode="+mode, prompts.System(mode))
	}
	for _, brief := range skills.All() {
		full, ok := skills.Read(brief.Name)
		if !ok {
			t.Fatalf("读取内置技能 %s 失败", brief.Name)
		}
		check("内置技能 "+brief.Name, full.Body)
	}
}
