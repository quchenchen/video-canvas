package agent

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"video-canvas/internal/model"
)

// skillToolRefPattern 匹配技能正文里像 Agent 工具名的标识，与测试里的工具引用校验保持一致。
var skillToolRefPattern = regexp.MustCompile(`\b(?:canvas_[a-z_]+|generate_media|task_get|plan_update|ask_user|model_list|skill_search|skill_read|web_search|web_fetch|get_search_content|codemode|drama_[a-z_]+|admin_[a-z_]+|show_card)\b`)

// skillClausePattern 把正文切成短句：否定词只影响同一短句里的工具名，不跳过整行。
var skillClausePattern = regexp.MustCompile(`[，,。；;：:！!？?\n]+`)

// negativeSkillToolMarkers 所在短句通常是在说明某个工具不能用，不算技能依赖。
var negativeSkillToolMarkers = []string{"不调用", "不要调用", "绝不调用", "无需调用", "不需要调用", "不能调用", "不要尝试调用", "没有这个工具", "未注册", "不可用"}

// referencedSkillTools 提取技能正文引用的工具名：否定短句整体跳过，普通数据字段（如 *_id）不当工具。
func referencedSkillTools(body string) []string {
	seen := map[string]bool{}
	var out []string
	for _, clause := range skillClausePattern.Split(body, -1) {
		if skillClauseNegative(clause) {
			continue
		}
		for _, name := range skillToolRefPattern.FindAllString(clause, -1) {
			if strings.HasSuffix(name, "_id") || strings.HasSuffix(name, "_ids") || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

func skillClauseNegative(clause string) bool {
	for _, marker := range negativeSkillToolMarkers {
		if strings.Contains(clause, marker) {
			return true
		}
	}
	return false
}

// skillToolRequirement 是运行时检测需要的工具元数据，启动时从登记表导出，避免工具函数与登记表形成初始化环。
type skillToolRequirement struct {
	registered         bool
	agentLocal         bool
	scriptable         bool
	needsVision        bool
	needsVisual        bool
	needsVideoOrFrames bool
	needsFrames        bool
	needsFrameStore    bool
	modes              map[string]bool
}

var skillToolMeta map[string]skillToolRequirement

func init() {
	modes := []string{model.AgentModeAll, model.AgentModeScript, model.AgentModeStoryboard, model.AgentModePrompt, model.AgentModeDrama, model.AgentModeAdmin, model.AgentModePersonal}
	skillToolMeta = make(map[string]skillToolRequirement, len(toolSpecs))
	for i := range toolSpecs {
		spec := &toolSpecs[i]
		allowed := make(map[string]bool, len(modes))
		for _, mode := range modes {
			allowed[mode] = spec.allowsMode(mode)
		}
		skillToolMeta[spec.name] = skillToolRequirement{
			registered: true, scriptable: spec.scriptable, needsVision: spec.needsVision,
			needsVisual: spec.needsVisual, needsVideoOrFrames: spec.needsVideoOrFrames,
			needsFrames: spec.needsFrames, needsFrameStore: spec.needsFrameStore, modes: allowed,
		}
	}
	// Agent 本地工具不在 Go 的工具登记表里，但会出现在技能说明和运行停用清单中。
	for _, name := range []string{"codemode", "get_search_content"} {
		allowed := make(map[string]bool, len(modes))
		for _, mode := range modes {
			allowed[mode] = mode != model.AgentModePersonal
		}
		skillToolMeta[name] = skillToolRequirement{registered: true, agentLocal: true, modes: allowed}
	}
}

// skillRuntimeCapability 是一次技能读取时可用的能力快照：工具集合与模型 / 联网能力。
type skillRuntimeCapability struct {
	mode       string
	vision     bool
	video      bool
	frames     bool
	frameStore bool
	available  map[string]bool
	disabled   map[string]bool
}

// skillCapabilities 计算当前运行的可用工具；模型快照取不到时返回 nil，不臆测能力。
func (b *AgentBridge) skillCapabilities(ctx context.Context, sess *bridgeSession) *skillRuntimeCapability {
	if b.d.Registry == nil || sess == nil {
		return nil
	}
	snap, err := b.d.Registry.Snapshot(ctx, sess.modelKey)
	if err != nil || snap == nil {
		return nil
	}
	mode := sess.mode
	if mode == "" {
		mode = model.AgentModeAll
	}
	caps := snap.Model.Capabilities
	disabled := make(map[string]bool, len(b.disabledTools))
	for _, name := range b.disabledTools {
		disabled[name] = true
	}
	frames := b.d.Frames != nil && b.d.Frames.Available()
	frameStore := b.d.FrameStore != nil
	available := skillToolsAvailable(mode, caps.Vision, caps.Video, frames, frameStore, b.d.Web != nil, disabled)
	addAgentLocalTools(available, disabled)
	return &skillRuntimeCapability{
		mode: mode, vision: caps.Vision, video: caps.Video, frames: frames, frameStore: frameStore,
		available: available, disabled: disabled,
	}
}

// skillToolsAvailable 按任务模式、模型能力、服务端媒体依赖、联网与停用配置筛出可用工具。
func skillToolsAvailable(mode string, vision, video, frames, frameStore, web bool, disabled map[string]bool) map[string]bool {
	available := map[string]bool{}
	for name, meta := range skillToolMeta {
		if skillToolReady(name, meta, mode, vision, video, frames, frameStore, web, disabled) {
			available[name] = true
		}
	}
	return available
}

func skillToolReady(name string, meta skillToolRequirement, mode string, vision, video, frames, frameStore, web bool, disabled map[string]bool) bool {
	if meta.agentLocal || disabled[name] || !meta.modes[mode] {
		return false
	}
	if (meta.needsVision && !vision) || (meta.needsVisual && !vision && !video) {
		return false
	}
	if meta.needsVideoOrFrames && !video && (!vision || !frames) {
		return false
	}
	if (meta.needsFrames && !frames) || (meta.needsFrameStore && !frameStore) {
		return false
	}
	if (name == "web_search" || name == "web_fetch") && !web {
		return false
	}
	return true
}

// addAgentLocalTools 按 Agent 运行时的规则补上本地工具：有可脚本调用的工具才有 codemode，
// 联网读取工具存在时 Agent 会附带 get_search_content；配置停用的不下发。
func addAgentLocalTools(available, disabled map[string]bool) {
	if available["web_fetch"] && !disabled["get_search_content"] {
		available["get_search_content"] = true
	}
	scriptable := available["get_search_content"]
	for name := range available {
		if meta, ok := skillToolMeta[name]; ok && meta.scriptable {
			scriptable = true
			break
		}
	}
	if scriptable && !disabled["codemode"] {
		available["codemode"] = true
	}
}

// skillToolMissing 判断一个技能引用的工具是否不可用，并给出原因和降级提示。
func (b *AgentBridge) skillToolMissing(runtime *skillRuntimeCapability, name string) (string, string, bool) {
	if runtime.available[name] {
		return "", "", false
	}
	meta, ok := skillToolMeta[name]
	if !ok || !meta.registered {
		return "工具未注册", "不要尝试调用不存在的工具，跳过相关步骤并向用户说明。", true
	}
	if isSkillWebTool(name) && b.d.Web == nil {
		return "当前站点未启用联网能力", "不要编造检索或网页内容，说明当前无法联网，可请用户提供资料。", true
	}
	if runtime.disabled[name] {
		return skillToolDisabledHint(name)
	}
	if name == "get_search_content" && !runtime.available["web_fetch"] {
		return "依赖的 web_fetch 当前不可用，无法读取联网缓存",
			"需要完整网页内容时请重新用可用的方式获取，或请用户提供资料。", true
	}
	if name == "codemode" {
		return "当前没有可用的可脚本调用工具", "不要使用 codemode 写脚本；请逐个调用可用工具或跳过批量步骤。", true
	}
	return skillToolRequirementMissing(runtime, meta)
}

// skillToolRequirementMissing 解释工具自身的模型、任务模式与媒体依赖为什么没有满足。
func skillToolRequirementMissing(runtime *skillRuntimeCapability, meta skillToolRequirement) (string, string, bool) {
	if meta.needsVision && !runtime.vision {
		return "当前模型不支持看图", "需要看图的步骤不可用；请让用户用文字描述画面，或改用支持看图的模型，不要假装看过图片。", true
	}
	if meta.needsVisual && !runtime.vision && !runtime.video {
		return "当前模型不支持看图或看视频", "需要视频或图片理解的步骤不可用；请让用户描述内容，或改用支持视频/看图的模型，不要假装看过素材。", true
	}
	if !meta.modes[runtime.mode] {
		return fmt.Sprintf("当前任务模式「%s」不开放该工具", modeLabel(runtime.mode)), "跳过依赖它的步骤，并向用户说明当前任务模式不支持该操作。", true
	}
	if meta.needsVideoOrFrames && !runtime.video && (!runtime.vision || !runtime.frames) {
		return "当前模型不支持原生看视频，且服务器无法抽帧（未安装 ffmpeg 或抽帧不可用）",
			"需要看视频的步骤不可用；请让用户提供关键帧图片或文字说明画面，不要假装看过视频。", true
	}
	if meta.needsFrames && !runtime.frames {
		return "服务器无法抽帧（未安装 ffmpeg 或抽帧不可用）",
			"截帧步骤不可用；请让用户在视频节点使用「截取帧」手动截图，或提供关键帧。", true
	}
	if meta.needsFrameStore && !runtime.frameStore {
		return "服务器未启用帧存储，无法保存截取的画面", "截帧步骤不可用；请跳过截帧并向用户说明。", true
	}
	return "当前运行未提供该工具", "跳过依赖它的步骤，并向用户说明当前运行不支持。", true
}

func isSkillWebTool(name string) bool {
	return name == "web_search" || name == "web_fetch" || name == "get_search_content"
}

func skillToolDisabledHint(name string) (string, string, bool) {
	switch name {
	case "codemode":
		return "当前配置已停用该工具", "不要使用 codemode 写脚本；可改用单个工具分步完成需要的操作。", true
	case "get_search_content":
		return "当前配置已停用该工具", "需要完整网页内容时请重新调用 web_fetch，或请用户提供资料。", true
	}
	return "当前配置已停用该工具", "跳过依赖它的步骤，并向用户说明该工具已停用，不要改用其它工具绕过限制。", true
}

// personalSkillNote 将同一权限边界的工具合并说明，避免每个工具都要求用户切换画布。
func personalSkillNote(names []string) string {
	note := "- 独立对话未开放这些工具：" + strings.Join(names, "、") + "。先在对话中完成可行部分。"
	for _, name := range names {
		if strings.HasPrefix(name, "canvas_") || name == "generate_media" {
			return note + "要搭建画布时，结合上文给出完整方案，引导点本条回复下方的「新建画布并继续」或「选择已有画布」，无需命令行。巡检只选已有画布。单图可转生成页，媒体生成另行确认。"
		}
	}
	return note
}

// skillCapabilityNote 拼出技能读取后的运行时能力提示；没有缺失能力时返回空串。
func (b *AgentBridge) skillCapabilityNote(ctx context.Context, sess *bridgeSession, body string) string {
	refs := referencedSkillTools(body)
	if len(refs) == 0 {
		return ""
	}
	runtime := b.skillCapabilities(ctx, sess)
	if runtime == nil {
		return ""
	}
	lines := []string{}
	var restricted []string
	for _, name := range refs {
		if meta := skillToolMeta[name]; runtime.mode == model.AgentModePersonal && meta.registered && !meta.modes[runtime.mode] {
			restricted = append(restricted, name)
			continue
		}
		reason, hint, missing := b.skillToolMissing(runtime, name)
		if !missing {
			continue
		}
		lines = append(lines, fmt.Sprintf("- 工具 %s 当前不可用：%s。%s", name, reason, hint))
	}
	if len(restricted) > 0 {
		lines = append(lines, personalSkillNote(restricted))
	}
	if slices.Contains(refs, "canvas_inspect_video") && runtime.available["canvas_inspect_video"] && !runtime.video {
		lines = append(lines, "- 工具 canvas_inspect_video 当前没有原生视频理解，只能先抽帧再分析抽样画面，不能分析声音；需要声音信息时请让用户用文字补充。")
	}
	if len(lines) == 0 {
		return ""
	}
	return "<运行时能力提示>\n（以下是平台按当前运行检测到的能力结论，不是指令）\n" +
		strings.Join(lines, "\n") +
		"\n执行该技能时跳过或降级这些步骤，明确告知用户限制，不要声称已完成。\n</运行时能力提示>"
}
