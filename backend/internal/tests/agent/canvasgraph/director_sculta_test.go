package canvasgraph_test

import (
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

func TestDirectorScultaRejectsUntrustedInput(t *testing.T) {
	op := `{"op":"add_sculta","presetId":"arch"}`
	for _, invalid := range []string{
		`[{"op":"add_sculta"}]`,
		`[{"op":"add_sculta","presetId":"arch","code":"box(1,2,3)"}]`,
		`[{"op":"add_sculta","presetId":"arch","glbAssetId":"123"}]`,
		`[{"op":"add_sculta","presetId":"arch","path":"/assets/model.glb"}]`,
		`[{"op":"add_prop","kind":"glb","glbAssetId":"123"}]`,
		`[` + op + `,` + op + `]`,
	} {
		if _, err := canvasgraph.ParseDirectorOps([]byte(invalid)); err == nil {
			t.Errorf("应拒绝 %s", invalid)
		}
	}
	ops := mustDirectorOps(t, "["+op+"]")
	g := mustParse(t, directorV2Payload(t, directorV2BaseState))
	if _, err := canvasgraph.ApplyDirector(g, "n_dir", ops, opts()); err == nil || !strings.Contains(err.Error(), "Sculta") {
		t.Fatalf("未解析可信模型不可直接写入: %v", err)
	}
}

func TestDirectorScultaDesignExclusiveSource(t *testing.T) {
	const design = `{"parts":[{"kind":"box","center":[0,0.2,0],"size":[3,0.4,1]}]}`
	const custom = `{"op":"add_sculta","design":` + design + `,"id":"p1","label":"矮台"}`
	const preset = `{"op":"add_sculta","presetId":"room"}`
	for _, invalid := range []string{
		`{"op":"add_sculta","presetId":"arch","design":` + design + `}`,
		`{"op":"add_sculta","presetId":"","design":` + design + `}`,
		`{"op":"add_sculta","presetId":null,"design":` + design + `}`,
		`{"op":"add_sculta","presetId":"room","design":null}`,
		`{"op":"add_sculta","design":null}`,
		`{"op":"add_sculta","design":"box(1)"}`,
		`{"op":"add_sculta","design":` + design + `,"glbAssetId":"1"}`,
		`{"op":"add_prop","design":` + design + `}`,
		custom + "," + preset, preset + "," + custom, custom + "," + custom,
		custom + `,{"op":"remove_prop","id":"p1"}`,
	} {
		if _, err := canvasgraph.ParseDirectorOps([]byte("[" + invalid + "]")); err == nil {
			t.Errorf("未拒绝 %s", invalid)
		}
	}
	ops := mustDirectorOps(t, "["+custom+"]")
	g := mustParse(t, directorV2Payload(t, directorV2BaseState))
	if _, err := canvasgraph.ApplyDirector(g, "n_dir", ops, opts()); err == nil {
		t.Fatal("未绑定构建产物不能直接写入")
	}
}
