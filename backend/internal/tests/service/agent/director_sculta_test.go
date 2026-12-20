package agent_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/sculta"
	. "video-canvas/internal/service/agent"
)

const scultaAsset = "9007199254740997"
const scultaApply = "canvas_director_apply_ops"
const scultaGet = "canvas_director_get_state"

func newScultaBridge(t *testing.T, available bool, buildErr error) (*bridgeEnv, *int) {
	t.Helper()
	calls := 0
	b := newBridgeEnvWithTune(t, nil, &fakeWeb{}, func(d *BridgeDeps) {
		d.Canvas.SetScultaAvailable(func(context.Context) bool { return available })
		d.Canvas.SetScultaBuilder(func(_ context.Context, user uint64, id string) (string, [3]float64, error) {
			calls++
			if user != 1 || id != "room" {
				t.Fatalf("预设或用户不对 %d %s", user, id)
			}
			return scultaAsset, [3]float64{6, 3, 4}, buildErr
		})
	})
	b.repo.canvas.PayloadJSON = []byte(directorServiceLegacyPayload)
	return b, &calls
}

func TestDirectorScultaBuildsAndReplays(t *testing.T) {
	b, calls := newScultaBridge(t, true, nil)
	rc := platformCtx(1901001, "all")
	ctx := t.Context()
	read := execPlatform(ctx, t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
	var summary struct {
		Available bool            `json:"scultaAvailable"`
		Presets   []sculta.Preset `json:"scultaPresets"`
	}
	if read.IsError || json.Unmarshal([]byte(read.Content), &summary) != nil || !summary.Available || !reflect.DeepEqual(summary.Presets, sculta.Presets()) {
		t.Fatalf("摘要缺少可信预设: %+v", read)
	}
	action := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{
		{"op": "add_sculta", "presetId": "room", "id": "room01", "position": []int{1, 0, 2}},
		{"op": "update_actor", "id": "a1", "label": "主人公"},
	}}
	for range 2 {
		applied := execPlatform(WithIdempotencyKey(ctx, "sculta-key"), t, b, rc, "a", scultaApply, action)
		if applied.IsError || !strings.Contains(applied.Content, `"hasGlb":true`) || strings.Contains(applied.Content, scultaAsset) {
			t.Fatalf("摘要应报告成功且隐藏素材编号 %+v", applied)
		}
	}
	if len(b.repo.muts) != 1 || *calls != 1 {
		t.Fatalf("重复投递产生额外构建或写入，构建 %d 写入 %d", *calls, len(b.repo.muts))
	}
	data := mustParseGraph(t, b.repo).Node("n_dir").Data()
	if !canvasdoc.ValidStage3D(data["stage3d"]) || data["scene"] == nil {
		t.Fatal("当前舞台或旧恢复副本无效")
	}
	stage, _ := json.Marshal(data["stage3d"])
	for _, want := range []string{`"glbAssetId":"` + scultaAsset + `"`, `"size":[6,3,4]`, `"position":[1,0,2]`, `"label":"主人公"`, `"id":"room01"`, `"kind":"glb"`} {
		if !strings.Contains(string(stage), want) {
			t.Errorf("舞台缺少 %s: %s", want, stage)
		}
	}
}

func TestDirectorScultaPreflight(t *testing.T) {
	const add = `{"op":"add_sculta","presetId":"room","id":"p1"}`
	for _, tt := range []struct {
		name   string
		body   string
		unread bool
		mode   string
		want   string
	}{
		{"未读", add, true, "all", "先调用"},
		{"只读模式", add, true, "prompt", "模式"},
		{"伪造预设", `{"op":"add_sculta","presetId":"../foo"}`, false, "all", "presetId"},
		{"无效坐标", `{"op":"add_sculta","presetId":"room","position":[1,2]}`, false, "all", "position"},
		{"负尺寸", `{"op":"add_sculta","presetId":"room","size":[2,-1,1]}`, false, "all", "size"},
		{"同批重复预设", add + "," + add, false, "all", "最多"},
		{"同批移除", add + `,{"op":"remove_prop","id":"p1"}`, false, "all", "Sculta"},
		{"同批改型", add + `,{"op":"update_prop","id":"p1","kind":"box"}`, false, "all", "Sculta"},
		{"后续操作无效", add + `,{"op":"remove_camera","id":"missing"}`, false, "all", "不存在"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b, calls := newScultaBridge(t, true, nil)
			rc := platformCtx(1901002, tt.mode)
			if !tt.unread {
				execPlatform(t.Context(), t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
			}
			res := execPlatform(t.Context(), t, b, rc, "a", scultaApply, map[string]any{"nodeId": "n_dir", "ops": json.RawMessage("[" + tt.body + "]")})
			if !res.IsError || !strings.Contains(res.Content, tt.want) || *calls != 0 || len(b.repo.muts) != 0 || string(b.repo.canvas.PayloadJSON) != directorServiceLegacyPayload {
				t.Fatalf("预检错误不可构建或改图: %d, %+v", *calls, res)
			}
		})
	}
}

func TestDirectorScultaAvailabilityAndErrors(t *testing.T) {
	for _, tt := range []struct {
		name          string
		enabled       bool
		builderErr    error
		expectedCalls int
	}{
		{"不可用", false, nil, 0}, {"失败", true, errors.New("private script path"), 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b, calls := newScultaBridge(t, tt.enabled, tt.builderErr)
			rc := platformCtx(1901003, "all")
			read := execPlatform(t.Context(), t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
			if !tt.enabled && (!strings.Contains(read.Content, `"scultaAvailable":false`) || strings.Contains(read.Content, "scultaPresets")) {
				t.Fatalf("停用不应提供预设 %s", read.Content)
			}
			write := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{
				{"op": "update_actor", "id": "a1", "label": "不应写入"}, {"op": "add_sculta", "presetId": "room"},
			}}
			res := execPlatform(t.Context(), t, b, rc, "a", scultaApply, write)
			if !res.IsError || !strings.Contains(res.Content, "内置道具") || strings.Contains(res.Content, "private") || *calls != tt.expectedCalls || len(b.repo.muts) != 0 || string(b.repo.canvas.PayloadJSON) != directorServiceLegacyPayload {
				t.Fatalf("失败需降级并保留旧图: %d, %+v", *calls, res)
			}
		})
	}
}

func TestDirectorScultaRetryAndUndo(t *testing.T) {
	e := newAgentCanvasEnv(t)
	calls := 0
	e.svc.SetScultaAvailable(func(context.Context) bool { return true })
	e.svc.SetScultaBuilder(func(context.Context, uint64, string) (string, [3]float64, error) {
		calls++
		return scultaAsset, [3]float64{6, 3, 4}, nil
	})
	ops, err := canvasgraph.ParseDirectorOps([]byte(`[{"op":"create","position":{"x":0,"y":0}},{"op":"add_sculta","presetId":"room","size":[3,1.5,2]}]`))
	if err != nil {
		t.Fatal(err)
	}
	e.repo.beforeCommit = userSaves("keep")
	result, err := e.svc.ApplyDirectorOps(t.Context(), e.run, "tc", "", ops)
	if err != nil || len(result.Created) != 1 || calls != 1 || !strings.Contains(string(e.repo.canvas.PayloadJSON), `"size":[3,1.5,2]`) {
		t.Fatalf("冲突后应复用预设与尺寸: %d, %+v %v", calls, result, err)
	}
	e.repo.runs[1].Status = model.RunSucceeded
	undo, err := e.svc.Undo(t.Context(), 1, 1)
	if err != nil || undo.Reverted == 0 || e.payload(t).Node("keep") == nil || e.payload(t).Node(result.Created[0]) != nil {
		t.Fatalf("撤销破坏了已有节点: %+v %v", undo, err)
	}
}

func TestDirectorScultaRefusesReadonlyOrStale(t *testing.T) {
	for _, tt := range []string{"v1", "失效协作", "无权限"} {
		t.Run(tt, func(t *testing.T) {
			b, calls := newScultaBridge(t, true, nil)
			rc := platformCtx(1901004, "all")
			if tt == "v1" {
				b.repo.canvas.PayloadJSON = []byte(`{"nodes":[{"id":"n_dir","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","stage3d":{"version":1}}}],"edges":[]}`)
			}
			execPlatform(t.Context(), t, b, rc, "s", scultaGet, map[string]any{"nodeId": "n_dir"})
			if tt == "失效协作" {
				rc.CollaborationEpoch = 10
			}
			if tt == "无权限" {
				b.repo.canvas.UserID = 543
			}
			action := map[string]any{"nodeId": "n_dir", "ops": []map[string]any{{"op": "add_sculta", "presetId": "room"}}}
			args, _ := json.Marshal(action)
			res, err := b.br.ExecutePlatformTool(t.Context(), rc, "a", scultaApply, args)
			if tt == "失效协作" {
				var ec *errcode.Error
				if !errors.As(err, &ec) || ec.Code != errcode.ErrCanvasCollaborationSession.Code {
					t.Fatalf("应由平台拒绝失效协作: %v", err)
				}
			} else if err != nil || !res.IsError {
				t.Fatalf("应由工具拒绝写入: %+v, %v", res, err)
			}
			if *calls != 0 || len(b.repo.muts) != 0 {
				t.Fatalf("拒绝时不能构建或写入: %d %+v", *calls, res)
			}
		})
	}
}

func TestDirectorScultaToolContract(t *testing.T) {
	for _, d := range AgentToolDecls("all", true, false) {
		if d.Name == scultaGet && (!strings.Contains(d.Description, "scultaAvailable") || !strings.Contains(d.Description, "scultaPresets")) {
			t.Fatal("摘要说明需列出可用性与预设")
		}
		if d.Name != scultaApply {
			continue
		}
		var schema struct {
			Properties struct {
				Ops struct {
					Items struct {
						Properties map[string]struct {
							Enum []string `json:"enum"`
						} `json:"properties"`
					} `json:"items"`
				} `json:"ops"`
			} `json:"properties"`
		}
		if err := json.Unmarshal(d.Parameters, &schema); err != nil {
			t.Fatal(err)
		}
		fields := schema.Properties.Ops.Items.Properties
		if !slices.Contains(fields["op"].Enum, "add_sculta") {
			t.Fatal("小镜未声明 add_sculta")
		}
		var want []string
		for _, preset := range sculta.Presets() {
			want = append(want, preset.ID)
		}
		got := fields["presetId"].Enum
		if !slices.Equal(got, want) {
			t.Fatalf("小镜的 presetId 枚举与服务端目录不一致：got=%v，want=%v", got, want)
		}
		for _, id := range []string{"counter", "bench", "shelf"} {
			if !slices.Contains(got, id) {
				t.Errorf("小镜未提供常用物体 %s", id)
			}
		}
		for _, key := range []string{"glbAssetId", "code", "script", "path"} {
			if _, exists := fields[key]; exists {
				t.Errorf("工具参数不应包含 %s", key)
			}
		}
		return
	}
	t.Fatal("缺少导演台编排工具")
}

func TestDirectorScultaRejectsLostAccessAndBadResult(t *testing.T) {
	for _, tt := range []string{"撤权", "非法素材编号", "取消"} {
		t.Run(tt, func(t *testing.T) {
			e := newAgentCanvasEnv(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			e.svc.SetScultaAvailable(func(context.Context) bool { return true })
			e.svc.SetScultaBuilder(func(context.Context, uint64, string) (string, [3]float64, error) {
				id := scultaAsset
				switch tt {
				case "撤权":
					e.repo.canvas.UserID = 543
				case "非法素材编号":
					id = "assets/test.glb"
				case "取消":
					cancel()
				}
				return id, [3]float64{6, 3, 4}, nil
			})
			ops, err := canvasgraph.ParseDirectorOps([]byte(`[{"op":"create","position":{"x":0,"y":0}},{"op":"add_sculta","presetId":"room"}]`))
			if err != nil {
				t.Fatal(err)
			}
			_, err = e.svc.ApplyDirectorOps(ctx, e.run, "tc", "", ops)
			if err == nil || e.repo.commits != 0 || len(e.bc.msgs) > 0 || string(e.repo.canvas.PayloadJSON) != agentBase {
				t.Fatalf("失效构建不可写入: %d %v", e.repo.commits, err)
			}
		})
	}
}

func TestDirectorScultaConcurrentCollaborationReplay(t *testing.T) {
	e := newAgentCanvasEnv(t)
	e.repo.canvas.PayloadJSON = []byte(directorServiceLegacyPayload)
	e.run.CollaborationEpoch = 11
	e.repo.canvas.CollaborationActive = true
	e.repo.canvas.CollaborationEpoch = 11
	ctx, cancel := context.WithTimeout(WithIdempotencyKey(t.Context(), "sculta-collab"), 5*time.Second)
	defer cancel()
	var calls atomic.Int32
	started, release := make(chan struct{}, 2), make(chan struct{})
	e.svc.SetScultaAvailable(func(context.Context) bool { return true })
	e.svc.SetScultaBuilder(func(ctx context.Context, _ uint64, _ string) (string, [3]float64, error) {
		calls.Add(1)
		started <- struct{}{}
		select {
		case <-release:
			return scultaAsset, [3]float64{6, 3, 4}, nil
		case <-ctx.Done():
			return "", [3]float64{}, ctx.Err()
		}
	})
	if _, err := e.svc.DirectorState(ctx, e.run, "n_dir", "summary"); err != nil {
		t.Fatal(err)
	}
	ops, err := canvasgraph.ParseDirectorOps([]byte(`[{"op":"add_sculta","presetId":"room","id":"room01"}]`))
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	apply := func() { _, err := e.svc.ApplyDirectorOps(ctx, e.run, "tc", "n_dir", ops); results <- err }
	go apply()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("未进入建模")
	}
	go apply()
	close(release)
	for range 2 {
		select {
		case err := <-results:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("建模未完成")
		}
	}
	if calls.Load() != 1 || len(e.repo.muts) != 1 {
		t.Fatalf("同一请求不应重复建模或写入: %d %d", calls.Load(), len(e.repo.muts))
	}
	batch, err := repository.AgentCollaborationBatch(repository.CommitInput{Mutation: &e.repo.muts[0], CollaborationEpoch: 11})
	if err != nil || batch.Epoch != 11 || len(batch.Changes) != 1 {
		t.Fatalf("协作写入无法转换: %+v %v", batch, err)
	}
	if !strings.Contains(string(batch.Changes[0].Fields["data.stage3d"]), `"glbAssetId":"`+scultaAsset+`"`) {
		t.Fatalf("协作写入缺少模型引用 %+v", batch.Changes)
	}
}
