package agent_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	. "video-canvas/internal/service/agent"
)

const scultaBoxDesign = `{"parts":[{"kind":"box","center":[0,0.2,0],"size":[3,0.4,1],"color":[0.8,0.7,0.65]}]}`

type designSchema struct {
	Type                 string
	Properties           map[string]designSchema
	Required             []string
	AdditionalProperties *bool
	Items                *designSchema
	MinItems, MaxItems   int
	Minimum, Maximum     float64
	Enum                 []string
}

func TestDirectorScultaDesignDeclaredInDefaultSetup(t *testing.T) {
	b := newBridgeEnv(t)
	setup := prepare(t, b, platformCtx(1901100, ""), PrepareRequest{})
	found := false
	for _, d := range setup.Tools {
		if d.Name == scultaGet {
			found = strings.Contains(d.Description, "scultaCustomAvailable")
		}
		if d.Name != scultaApply {
			continue
		}
		for _, want := range []string{"scultaCustomAvailable", "presetId", "design", "二选一", "extrude", "profile", "每批最多一个"} {
			if !strings.Contains(d.Description, want) {
				t.Errorf("工具说明缺少 %s", want)
			}
		}
		var schema designSchema
		if err := json.Unmarshal(d.Parameters, &schema); err != nil {
			t.Fatal(err)
		}
		design := schema.Properties["ops"].Items.Properties["design"]
		assertDesignSchema(t, design)
	}
	if !found || !slices.Contains(toolNames(setup.Tools), scultaApply) {
		t.Fatal("默认画布模式需提供可探测、可执行的自定义建模")
	}
}

func assertDesignSchema(t *testing.T, design designSchema) {
	t.Helper()
	parts := design.Properties["parts"]
	if design.AdditionalProperties == nil || *design.AdditionalProperties || !slices.Equal(design.Required, []string{"parts"}) || parts.MinItems != 1 || parts.MaxItems != 32 || parts.Items == nil {
		t.Fatal("design 需限定 1–32 个部件且禁止额外字段")
	}
	part := parts.Items
	if part.AdditionalProperties == nil || *part.AdditionalProperties || !slices.Equal(part.Required, []string{"kind", "center", "size"}) || len(part.Properties) != 5 {
		t.Fatal("部件字段必须受限")
	}
	if !slices.Equal(part.Properties["kind"].Enum, []string{"box", "cylinder", "sphere", "extrude"}) {
		t.Fatal("未提供完整部件类型")
	}
	for name, want := range map[string][2]float64{"center": {-30, 30}, "size": {0.01, 30}, "color": {0, 1}} {
		v := part.Properties[name]
		if v.MinItems != 3 || v.MaxItems != 3 || v.Items == nil || v.Items.Type != "number" || v.Items.Minimum != want[0] || v.Items.Maximum != want[1] {
			t.Errorf("无效范围 %s", name)
		}
	}
	profile := part.Properties["profile"]
	if profile.MinItems != 3 || profile.MaxItems != 24 || profile.Items == nil || profile.Items.MinItems != 2 || profile.Items.MaxItems != 2 || profile.Items.Items == nil || profile.Items.Items.Maximum != 1 {
		t.Fatal("轮廓需限制到 3–24 个归一化 XY 点")
	}
}

func TestDirectorScultaPresetOnlyRunnerCannotBuildCustom(t *testing.T) {
	b, calls := newScultaBridge(t, true, nil)
	rc := platformCtx(1901101, "all")
	summary := execPlatform(t.Context(), t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
	if !strings.Contains(summary.Content, `"scultaCustomAvailable":false`) || !strings.Contains(summary.Content, `"scultaAvailable":true`) {
		t.Errorf("仅支持预设的运行器需正确报告能力 %s", summary.Content)
	}
	action := map[string]any{"nodeId": "n_dir", "ops": json.RawMessage(`[{"op":"add_sculta","design":` + scultaBoxDesign + `}]`)}
	result := execPlatform(t.Context(), t, b, rc, "a", scultaApply, action)
	if !result.IsError || !strings.Contains(result.Content, "自定义") || *calls != 0 || len(b.repo.muts) != 0 {
		t.Fatalf("不可静默改用预设: %+v", result)
	}
}
