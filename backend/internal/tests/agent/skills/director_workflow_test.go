package skills_test

import (
	"math"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/agent/skills"
	"video-canvas/internal/sculta"
)

// TestDirectorSkillsStageEditingGuardrails 确保两个导演台入口都说明整轨写入、只读判断和实际导出选项。
func TestDirectorSkillsStageEditingGuardrails(t *testing.T) {
	for _, name := range []string{"director", "sculta-3d"} {
		t.Run(name, func(t *testing.T) {
			s, ok := skills.Read(name)
			if !ok {
				t.Fatalf("未找到技能 %s", name)
			}
			for _, term := range []string{
				"editable", "readonlyReason", "keys", "整条轨道", "清空",
				"各机位原轨道", "A→B 运镜", "起点 A", "抓取当前机位", "发送所选",
				"首尾帧", "不使用故事版", "多参全能参考",
			} {
				if !strings.Contains(s.Body, term) {
					t.Errorf("缺少导演台操作边界 %q", term)
				}
			}
		})
	}
}

// TestDirectorSkillGenerationAndReview 区分同批审批、异步验收与实际可见的视听内容。
func TestDirectorSkillGenerationAndReview(t *testing.T) {
	s, ok := skills.Read("director")
	if !ok {
		t.Fatal("未找到总导演技能")
	}
	for _, term := range []string{"items", "1–8", "同一张确认卡", "已有产物", "wait=false", "抽帧", "未分析声音"} {
		if !strings.Contains(s.Body, term) {
			t.Errorf("缺少生成或验收边界 %q", term)
		}
	}
	for _, claim := range []string{"单节点，弹", "每次会弹确认卡", "重做会覆盖", "全部有产物后核对画面与声音"} {
		if strings.Contains(s.Body, claim) {
			t.Errorf("总导演不应作此承诺 %q", claim)
		}
	}
}

// TestDirectorScultaContract 让工作流和专用技能都按当前台的可用目录调用建模。
func TestDirectorScultaContract(t *testing.T) {
	for _, name := range []string{"director", "sculta-3d"} {
		skill, ok := skills.Read(name)
		if !ok {
			t.Fatalf("缺少技能 %s", name)
		}
		for _, token := range []string{"scultaAvailable", "scultaPresets", "scultaCustomAvailable", "add_sculta", "presetId", "design.parts", "extrude", "尖拱", "内置道具", "不传脚本", "update_prop"} {
			if !strings.Contains(skill.Body, token) {
				t.Errorf("%s 缺少 %s", name, token)
			}
		}
		for _, old := range []string{"小镜没有运行 Sculta", "小镜不能替用户生成或导入 GLB"} {
			if strings.Contains(skill.Body, old) {
				t.Errorf("%s 仍无条件拒绝预设生成", name)
			}
		}
	}
}

// TestDirectorSkillCustomArch 验证小镜看到的示例可直接经过舞台工具解析和真实的几何校验。
func TestDirectorSkillCustomArch(t *testing.T) {
	skill, ok := skills.Read("sculta-3d")
	if !ok {
		t.Fatal("缺少自定义建模技能")
	}
	_, body, ok := strings.Cut(skill.Body, "```json\n")
	if !ok {
		t.Fatal("缺少双柱尖拱示例")
	}
	example, _, ok := strings.Cut(body, "\n```")
	if !ok {
		t.Fatal("示例不完整")
	}
	ops, err := canvasgraph.ParseDirectorOps([]byte("[" + example + "]"))
	if err != nil {
		t.Fatal(err)
	}
	preset, raw := canvasgraph.DirectorScultaSource(ops)
	design, err := sculta.CompileDesign(raw)
	if err != nil || preset != "" || math.Abs(design.Size[0]-2.8) > 1e-6 || math.Abs(design.Size[1]-3.6) > 1e-6 {
		t.Fatalf("示例应当构建宽2.8米、高3.6米的自定义模型 %v", err)
	}
}

// TestDirectorAssetGuidance 小镜用骨骼角色实现人物设定，按在线预设目录生成布景。
func TestDirectorAssetGuidance(t *testing.T) {
	for _, name := range []string{"director", "sculta-3d"} {
		s, ok := skills.Read(name)
		if !ok {
			t.Fatal(name)
		}
		for _, term := range []string{"资产 → 物体 → Sculta 白模", "资产 → 人物", "主持讲解", "坐姿访谈", "回眸", "抱臂对峙", "talk", "sit", "lookBack", "armsCrossed", "posePreset", "add_actor", "scultaPresets"} {
			if !strings.Contains(s.Body, term) {
				t.Errorf("%s 缺少 %q", name, term)
			}
		}
	}
}
