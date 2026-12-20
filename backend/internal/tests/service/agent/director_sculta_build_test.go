package agent_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/sculta"
	. "video-canvas/internal/service/agent"
)

type customScultaRecorder struct {
	calls   int
	user    uint64
	size    [3]float64
	enabled bool
	err     error
}

func (r *customScultaRecorder) SupportsCustom() bool { return r.enabled }
func (r *customScultaRecorder) BuildCustomForAgent(_ context.Context, user uint64, design *sculta.Design) (string, [3]float64, error) {
	r.calls++
	r.user = user
	r.size = design.Size
	return scultaAsset, design.Size, r.err
}

func newCustomScultaBridge(t *testing.T, r *customScultaRecorder) *bridgeEnv {
	t.Helper()
	b := newBridgeEnvWithTune(t, nil, &fakeWeb{}, func(d *BridgeDeps) {
		d.Canvas.SetScultaAvailable(func(context.Context) bool { return true })
		d.Canvas.SetScultaBuilder(func(context.Context, uint64, string) (string, [3]float64, error) {
			t.Fatal("自定义造型不应退回预设")
			return "", [3]float64{}, nil
		})
		d.Canvas.SetScultaCustomBuilder(r)
	})
	b.repo.canvas.PayloadJSON = []byte(directorServiceLegacyPayload)
	return b
}

func TestDirectorScultaCustomBuildAndReplay(t *testing.T) {
	for _, label := range []string{"", "前景台"} {
		t.Run("标题-"+label, func(t *testing.T) {
			r := &customScultaRecorder{enabled: true}
			b := newCustomScultaBridge(t, r)
			rc := platformCtx(1901102, "")
			ctx := WithIdempotencyKey(t.Context(), "design-one")
			read := execPlatform(ctx, t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
			if read.IsError || !strings.Contains(read.Content, `"scultaCustomAvailable":true`) {
				t.Fatalf("应返回可建模: %+v", read)
			}
			op := map[string]any{"op": "add_sculta", "id": "new-shape", "design": json.RawMessage(scultaBoxDesign), "position": []int{1, 0, 2}}
			expected := "自定义白模"
			if label != "" {
				op["label"] = label
				expected = label
			}
			action := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{op, {"op": "update_actor", "id": "a1", "label": "主持人"}}}
			for range 2 {
				res := execPlatform(ctx, t, b, rc, "a", scultaApply, action)
				if res.IsError || !strings.Contains(res.Content, `"hasGlb":true`) || strings.Contains(res.Content, scultaAsset) {
					t.Fatalf("结果错误 %+v", res)
				}
			}
			if r.calls != 1 || r.user != 1 || r.size != [3]float64{3, 0.4, 1} || len(b.repo.muts) != 1 {
				t.Fatalf("构建或重放错误 %+v, 写入 %d", r, len(b.repo.muts))
			}
			data := mustParseGraph(t, b.repo).Node("n_dir").Data()
			stage, _ := json.Marshal(data["stage3d"])
			if !canvasdoc.ValidStage3D(data["stage3d"]) || strings.Contains(string(stage), `"parts"`) || strings.Contains(string(stage), `"design"`) {
				t.Fatal("舞台应只保存已构建模型的素材引用")
			}
			for _, want := range []string{`"glbAssetId":"` + scultaAsset + `"`, `"position":[1,0,2]`, `"size":[3,0.4,1]`, `"label":"` + expected + `"`, `"label":"主持人"`} {
				if !strings.Contains(string(stage), want) {
					t.Errorf("缺少 %s", want)
				}
			}
		})
	}
}

func TestDirectorScultaCustomPreflight(t *testing.T) {
	const op = `{"op":"add_sculta","design":` + scultaBoxDesign + `}`
	for _, tt := range []struct{ name, body, want string }{
		{"缺少读取", op, "先调用"},
		{"非法脚本", `{"op":"add_sculta","design":{"script":"private","parts":[]}}`, "design"},
		{"错误几何", `{"op":"add_sculta","design":{"parts":[{"kind":"sphere","center":[0,0,0],"size":[3,1,2]}]}}`, "design"},
		{"无轮廓", `{"op":"add_sculta","design":{"parts":[{"kind":"extrude","center":[0,0,0],"size":[1,1,1]}]}}`, "design"},
		{"越权", op, "画布"},
		{"只读版本", op, "v1"},
		{"同批失败", op + `,{"op":"remove_camera","id":"gone"}`, "不存在"},
		{"撤销能力", op, "自定义"},
		{"构建失败", op, "未修改"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := &customScultaRecorder{enabled: true}
			b := newCustomScultaBridge(t, r)
			rc := platformCtx(1901103, "all")
			if tt.name == "只读版本" {
				b.repo.canvas.PayloadJSON = []byte(`{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","stage3d":{"version":1}}}],"edges":[]}`)
			}
			before := string(b.repo.canvas.PayloadJSON)
			if tt.name != "缺少读取" {
				summary := execPlatform(t.Context(), t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
				if tt.name == "只读版本" && !strings.Contains(summary.Content, `"scultaCustomAvailable":false`) {
					t.Fatal("只读舞台不应宣称可自定义建模")
				}
			}
			wantCalls := 0
			switch tt.name {
			case "撤销能力":
				r.enabled = false
			case "越权":
				b.repo.canvas.UserID = 123
			case "构建失败":
				r.err = errors.New("private compiler log")
				wantCalls = 1
			}
			action := map[string]any{"nodeId": "n_dir", "ops": json.RawMessage("[" + tt.body + "]")}
			res := execPlatform(t.Context(), t, b, rc, "a", scultaApply, action)
			if !res.IsError || !strings.Contains(res.Content, tt.want) || strings.Contains(res.Content, "private") || r.calls != wantCalls || len(b.repo.muts) != 0 || string(b.repo.canvas.PayloadJSON) != before {
				t.Fatalf("预检或失败降级错误: 调用 %d, %+v", r.calls, res)
			}
		})
	}
}
