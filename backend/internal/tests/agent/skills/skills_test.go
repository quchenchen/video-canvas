package skills_test

import (
	"strings"
	"testing"

	"video-canvas/internal/agent/skills"
)

// 内置技能库随二进制发布。技能目录里有内容后，这几个用例锁住目录、搜索、读取和标签的基本契约。
func TestBuiltInLibrary(t *testing.T) {
	all := skills.All()
	if len(all) == 0 {
		t.Fatal("内置技能库不应为空")
	}
	seen := make(map[string]bool, len(all))
	for _, b := range all {
		if b.Name == "" || b.Title == "" || b.Description == "" {
			t.Errorf("技能摘要不完整: %+v", b)
		}
		if seen[b.Name] {
			t.Errorf("技能名重复: %s", b.Name)
		}
		seen[b.Name] = true
		s, ok := skills.Read(b.Name)
		if !ok {
			t.Errorf("技能目录里有 %s，Read 应能读到", b.Name)
		} else if strings.TrimSpace(s.Body) == "" {
			t.Errorf("技能 %s 正文为空", b.Name)
		}
		if tags := skills.Tags(b.Name); len(tags) == 0 {
			t.Errorf("技能 %s 应有搜索标签", b.Name)
		}
	}

	first := all[0]
	if got := skills.Search(""); len(got) == 0 || len(got) > skills.MaxResults {
		t.Errorf("空关键词搜索应返回 1..%d 个技能，得到 %d", skills.MaxResults, len(got))
	}
	if got := skills.Search(first.Name); len(got) == 0 || got[0].Name == "" {
		t.Errorf("按技能名搜索 %q 应有结果", first.Name)
	}
	if got := skills.Search("zzzz-no-such-skill"); len(got) != 0 {
		t.Errorf("无关键词匹配时应返回空: %+v", got)
	}

	for _, name := range []string{"script-breakdown", "../etc/passwd", "", "   "} {
		if _, ok := skills.Read(name); ok {
			t.Errorf("读 %q 应返回 false，不做任何路径解析", name)
		}
	}
	if skills.Tags("script-breakdown") != nil {
		t.Error("不存在的技能没有标签")
	}
}

// 核对随包目录，避免缺少可用技能或意外发布未上架的技能。
func TestBuiltInCatalog(t *testing.T) {
	want := []string{
		"action-choreography-director", "anime-keyframe-motion-director", "canvas-asset-wiring-auditor",
		"character-casting-turnaround", "cinematic-shot-designer", "commerce-ugc-15s-ad",
		"game-pv-trailer-builder", "music-mv-beat-storyboard", "sculta-3d", "cli",
		"comic-drama", "director", "short-drama",
		"product-hero-commercial", "prompt-diagnose-aspect-reframe", "short-drama-hook-rewriter",
		"storyboard-script-breakdown",
	}
	if got := len(skills.All()); got != len(want) {
		t.Errorf("内置技能数 %d，期望 %d", got, len(want))
	}
	for _, name := range want {
		s, ok := skills.Read(name)
		if !ok {
			t.Errorf("缺少技能 %s", name)
			continue
		}
		if s.Title == "" || len(s.Tags) == 0 || len(s.Body) < 200 {
			t.Errorf("技能 %s 元数据或正文不完整: title=%q tags=%v body=%d", name, s.Title, s.Tags, len(s.Body))
		}
	}
	for _, q := range []string{"短剧", "分镜", "3d", "提示词", "角色"} {
		if got := skills.Search(q); len(got) == 0 {
			t.Errorf("搜索 %q 应有结果", q)
		}
	}
}

// 内置技能正文面向连镜用户与 Agent，不应残留参考项目的品牌、工具前缀、渠道名或特定供应商模型键。
func TestNoReferenceBrandLeak(t *testing.T) {
	forbidden := []string{
		"OpenDesign", "opendesign", "AtlasCloud", "atlascloud", "BYOK",
		"seedance", "nano-banana", "happywan", "minimax/", "elevenlabs/", "deepseek",
		"gpt-image", "gemini", "qwen", "veed/", "flux-", "magi-2", "takeHistory",
		"consistencyLock", "audioTrackKind", "subtitlesSrt",
	}
	for _, s := range skills.All() {
		full, _ := skills.Read(s.Name)
		text := s.Name + "\n" + s.Title + "\n" + s.Description + "\n" + strings.Join(full.Tags, " ") + "\n" + full.Body
		lower := strings.ToLower(text)
		for _, bad := range forbidden {
			needle := strings.ToLower(bad)
			if strings.Contains(lower, needle) {
				t.Errorf("技能 %s 残留参考项目词 %q", s.Name, bad)
			}
		}
	}
}

// 会搭建或改写画布节点的技能必须写明当前画布的布局/分组能力边界，避免把节点堆在一起或声称自动排版。
func TestSkillsCanvasLayoutCapabilities(t *testing.T) {
	builders := []string{
		"action-choreography-director", "anime-keyframe-motion-director", "character-casting-turnaround",
		"commerce-ugc-15s-ad", "game-pv-trailer-builder", "music-mv-beat-storyboard",
		"sculta-3d", "cli", "comic-drama", "director",
		"short-drama", "product-hero-commercial",
		"storyboard-script-breakdown",
	}
	for _, name := range builders {
		s, ok := skills.Read(name)
		if !ok {
			t.Fatalf("缺少技能 %s", name)
		}
		for _, want := range []string{
			"position", "分组", "canvas_arrange", "row", "column", "grid", "120", "80",
		} {
			if !strings.Contains(s.Body, want) {
				t.Errorf("技能 %s 缺画布布局/分组约束 %q", name, want)
			}
		}
	}
	for _, name := range []string{
		"canvas-asset-wiring-auditor", "cinematic-shot-designer", "prompt-diagnose-aspect-reframe",
	} {
		s, ok := skills.Read(name)
		if !ok {
			t.Fatalf("缺少技能 %s", name)
		}
		for _, want := range []string{
			"position", "分组", "canvas_arrange", "row", "column", "grid",
		} {
			if !strings.Contains(s.Body, want) {
				t.Errorf("巡检/改写类技能 %s 缺画布能力边界 %q", name, want)
			}
		}
	}
}

func TestCLISkillDocumentsCurrentCanvasCommands(t *testing.T) {
	s, ok := skills.Read("cli")
	if !ok {
		t.Fatal("缺少 cli 技能")
	}
	for _, want := range []string{
		"vc status", "vc doctor", "canvas media inspect", "canvas workflow build", "position", "分组",
	} {
		if !strings.Contains(s.Body, want) {
			t.Errorf("cli 技能缺当前 CLI 能力说明 %q", want)
		}
	}
}

func TestParse(t *testing.T) {
	doc := "---\nname: demo\ntitle: 演示\ndescription: 一句话说明\ntags: [甲, 乙 ,]\n---\n\n正文第一行\n第二行\n"
	s, err := skills.Parse(doc)
	if err != nil {
		t.Fatal(err)
	}
	if s.Name != "demo" || s.Title != "演示" || s.Description != "一句话说明" {
		t.Errorf("头部解析错误: %+v", s)
	}
	if len(s.Tags) != 2 || s.Tags[0] != "甲" || s.Tags[1] != "乙" {
		t.Errorf("标签应去掉括号、空白和空项: %v", s.Tags)
	}
	if s.Body != "正文第一行\n第二行" || strings.HasPrefix(s.Body, "---") {
		t.Errorf("正文应去掉头部和首尾空白: %q", s.Body)
	}

	t.Run("没写 title 取 name", func(t *testing.T) {
		s, err := skills.Parse("---\nname: demo\ndescription: d\n---\n正文")
		if err != nil || s.Title != "demo" {
			t.Errorf("%+v %v", s, err)
		}
	})
	t.Run("格式不对报错", func(t *testing.T) {
		for name, raw := range map[string]string{
			"没有头部":     "正文",
			"头部没有结束标记": "---\nname: a\ndescription: d\n正文",
			"缺 name":   "---\ndescription: d\n---\n正文",
			"缺说明":      "---\nname: a\n---\n正文",
		} {
			if _, err := skills.Parse(raw); err == nil {
				t.Errorf("%s 应报错", name)
			}
		}
	})
}

// 内置 director 技能要同步导演台快照工作流：区分临时试拍、保存快照与发送到画布，且不能声称 Agent 能自己抓取。
func TestDirectorSkillSnapshotWorkflow(t *testing.T) {
	s, ok := skills.Read("director")
	if !ok {
		t.Fatal("缺少 director 技能")
	}
	for _, want := range []string{
		"临时试拍", "不上传", "抓取快照", "不会自动在画布上建节点", "发送快照到画布",
		"24", "不再重复建节点", "没有浏览器抓取",
	} {
		if !strings.Contains(s.Body, want) {
			t.Errorf("director 技能缺少快照流程说明 %q", want)
		}
	}
}

// 导演台内的布景请求不应套用画布通用的建节点、连线和生成流程。
func TestDirectorSkillWorkbenchScope(t *testing.T) {
	s, ok := skills.Read("director")
	if !ok {
		t.Fatal("缺少 director 技能")
	}
	for _, want := range []string{
		"【当前 3D 导演台】nodeId=", "顶栏", "底部", "当前画布会话", "选中对象", "当前机位",
		"禁止新建导演台", "保留无关对象和关键帧", "画布改动", "撤销本轮",
		"资产 → 人物 → 场景灵感", "双人对话", "单人访谈", "产品静物",
		"只填入", "不自动发送", "不改变场景", "可复制示例", "场景备注", "不会自动发送",
	} {
		if !strings.Contains(s.Body, want) {
			t.Errorf("director 技能缺少全屏工作台指引 %q", want)
		}
	}
}

// 导演台布景在当前导演台内优先摆位，外部模型和截图均需用户明确操作。
func TestSculta3DUsesCurrentDirectorBeforeExternalModel(t *testing.T) {
	s, ok := skills.Read("sculta-3d")
	if !ok || !strings.Contains(s.Description, "3D 导演台") || !strings.Contains(strings.Join(s.Tags, ","), "导演台") {
		t.Error("目录与搜索标签应把 3D 导演台布景指向导演台")
	}
	read, write := strings.Index(s.Body, "canvas_director_get_state"), strings.Index(s.Body, "canvas_director_apply_ops")
	if read < 0 || write <= read {
		t.Error("当前导演台必须先核对状态再改舞台")
	}
	for _, want := range []string{"【当前 3D 导演台】nodeId=", "选中对象", "当前机位", "同一 nodeId", "保留无关对象和关键帧", "禁止新建导演台", "独立对话", "外部 Sculta", "自包含", "50MB", "资产 → 物体 → 导入 GLB", "update_prop", "临时试拍", "发送快照到画布", "首尾帧", "不使用故事版"} {
		if !strings.Contains(s.Body, want) {
			t.Errorf("白模技能缺少 %q", want)
		}
	}
	if strings.Contains(s.Body, "请在终端用外部 Sculta 命令生成") {
		t.Error("导演台摆位不能要求先运行外部工具")
	}
}

func TestSkillsUseInAppCanvasHandoff(t *testing.T) {
	for name, terms := range map[string][]string{
		"director":                     {"「新建画布并继续」", "「选择已有画布」", "小镜方案", "省略 model 和 mode", "自动添加"},
		"character-casting-turnaround": {"「新建画布并继续」", "「选择已有画布」", "角色卡"},
		"sculta-3d":                    {"没有导演台", "自动添加", "多个", "按权限", "「选择导演台」", "草稿"},
		"canvas-asset-wiring-auditor":  {"「选择已有画布」", "草稿"},
		"cli":                          {"明确要求", "站内"},
	} {
		s, ok := skills.Read(name)
		if !ok {
			t.Fatalf("缺少技能 %q", name)
		}
		for _, want := range terms {
			if !strings.Contains(s.Body, want) {
				t.Errorf("%s 缺少 %q", name, want)
			}
		}
		if name == "director" && strings.Contains(s.Body, "vc canvas create") {
			t.Error("总导演不能将站内新建画布引导到命令行")
		}
	}
}

// 方案可直接在独立对话交付。画布写入、媒体审批和外部剪辑要分别说明。
func TestSkillExecutionBoundaries(t *testing.T) {
	tests := []struct {
		name  string
		need  []string
		avoid []string
	}{
		{"canvas-asset-wiring-auditor", []string{"独立音频", "音频未分析", "Token", "六步"}, []string{"五步巡检", "视频 / 音频节点，用"}},
		{"storyboard-script-breakdown", []string{"不生成媒体", "另行"}, []string{"零花费", "申请生成"}},
		{"action-choreography-director", []string{"首尾帧", "故事版", "最多 8"}, []string{"每个节点都会弹", "参考或次帧"}},
		{"product-hero-commercial", []string{"自动", "参考图"}, []string{"mode: i2i", "超分节点"}},
		{"anime-keyframe-motion-director", []string{"原稿", "图片节点"}, []string{"超分节点"}},
		{"character-casting-turnaround", []string{"不会自动携带", "开启声音生成"}, nil},
		{"music-mv-beat-storyboard", []string{"用户提供", "时码", "无法自动"}, nil},
		{"game-pv-trailer-builder", []string{"已有视频节点", "剪辑台"}, []string{"交错时间线节点"}},
		{"commerce-ugc-15s-ad", []string{"剪辑台", "不保证", "时长"}, nil},
		{"short-drama", []string{"按需", "场景图", "音频未分析"}, []string{"任何时候先调用", "所有镜头关键帧连上"}},
		{"comic-drama", []string{"按需", "场景图"}, []string{"场景图先建好"}},
		{"prompt-diagnose-aspect-reframe", []string{"粘贴", "已有节点"}, nil},
		{"cinematic-shot-designer", []string{"固定机位", "不写回"}, []string{"写回画布只更新"}},
		{"short-drama-hook-rewriter", []string{"不触发生成", "实际留存"}, []string{"为什么在第 0–3 秒流失观众"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, ok := skills.Read(tt.name)
			if !ok {
				t.Fatalf("未找到 %s", tt.name)
			}
			for _, term := range tt.need {
				if !strings.Contains(s.Body, term) {
					t.Errorf("缺少使用边界 %q", term)
				}
			}
			for _, term := range tt.avoid {
				if strings.Contains(s.Body, term) {
					t.Errorf("存在不支持的指引 %q", term)
				}
			}
		})
	}
}
