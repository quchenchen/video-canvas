package service_test

import (
	"context"
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"

	"video-canvas/internal/config"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/sculta"
	"video-canvas/internal/service"
)

type fakeScultaRunner struct {
	output *sculta.Output
	err    error
	calls  int
}

func (r *fakeScultaRunner) Status(context.Context) sculta.Status {
	return sculta.Status{Available: r.err == nil, Presets: sculta.Presets()}
}
func (r *fakeScultaRunner) Build(_ context.Context, id string) (*sculta.Output, error) {
	r.calls++
	if id != "room" {
		return nil, sculta.ErrInvalidPreset
	}
	return r.output, r.err
}

func TestScultaRegistersOwnedModelAndPreview(t *testing.T) {
	assets, repo, store := newAssetTestService(config.Storage{})
	runner := &fakeScultaRunner{output: &sculta.Output{GLB: validTestGLB(t), Preview: assetTestPNG(t, 4, 4)}}
	svc := service.NewScultaService(runner, assets)
	if !svc.Available(t.Context()) || len(svc.Status(t.Context()).Presets) < 1 {
		t.Fatal("预设目录不可用")
	}
	result, err := svc.Build(t.Context(), 42, "room")
	if err != nil {
		t.Fatal(err)
	}
	id, err := strconv.ParseUint(result.AssetID, 10, 64)
	if err != nil || id == 0 || result.URL == "" || result.Name == "" || result.Size[0] <= 0 || !strings.HasPrefix(result.Preview, "data:image/png;base64,") {
		t.Fatalf("建模结果不完整 %+v", result)
	}
	a := repo.rows[id]
	if a == nil || a.UserID != 42 || a.Kind != "model3d" || a.MimeType != "model/gltf-binary" || len(store.objects) != 1 {
		t.Fatalf("应只登记本人模型 %+v", a)
	}
	if _, err := assets.View(t.Context(), 43, id); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Errorf("模型跨账号泄露 %v", err)
	}
	agentID, size, err := svc.BuildForAgent(t.Context(), 42, "room")
	if err != nil || agentID == "" || size != result.Size {
		t.Fatalf("小镜未取得模型 %s %v %v", agentID, size, err)
	}
}

func TestScultaFailureDoesNotWrite(t *testing.T) {
	for _, tc := range []struct {
		name   string
		uid    uint64
		preset string
		cause  error
		bad    string
		want   int
		calls  int
	}{
		{"未登录", 0, "room", nil, "", 10003, 0},
		{"未知预设", 7, "unknown", nil, "", 10001, 0},
		{"禁用", 7, "room", sculta.ErrUnavailable, "", 59001, 1},
		{"并发已满", 7, "room", sculta.ErrBusy, "", 10005, 1},
		{"无效预设", 7, "room", sculta.ErrInvalidPreset, "", 10001, 1},
		{"构建失败", 7, "room", errors.New("private/path"), "", 59002, 1},
		{"超时", 7, "room", context.DeadlineExceeded, "", 59003, 1},
		{"取消", 7, "room", context.Canceled, "", 59004, 1},
		{"模型异常", 7, "room", nil, "glb", 59002, 1},
		{"预览异常", 7, "room", nil, "preview", 59002, 1},
		{"空输出", 7, "room", nil, "nil", 59002, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assets, repo, store := newAssetTestService(config.Storage{})
			out := &sculta.Output{GLB: validTestGLB(t), Preview: assetTestPNG(t, 4, 4)}
			switch tc.bad {
			case "glb":
				out.GLB = out.Preview
			case "preview":
				out.Preview = []byte("not a png")
			case "nil":
				out = nil
			}
			runner := &fakeScultaRunner{output: out, err: tc.cause}
			got, err := service.NewScultaService(runner, assets).Build(t.Context(), tc.uid, tc.preset)
			var e *errcode.Error
			if got != nil || !errors.As(err, &e) || e.Code != tc.want || strings.Contains(e.Msg, "private/") {
				t.Errorf("错误暴露或映射不正确 %v %v", got, err)
			}
			if len(repo.rows) != 0 || len(store.objects) != 0 || runner.calls != tc.calls {
				t.Errorf("失败产生副作用或多次构建 %d", runner.calls)
			}
		})
	}
}

func TestScultaCancelledBeforeStartAndUploadLimit(t *testing.T) {
	assets, repo, _ := newAssetTestService(config.Storage{MaxUpload: 1})
	r := &fakeScultaRunner{output: &sculta.Output{GLB: validTestGLB(t), Preview: assetTestPNG(t, 2, 2)}}
	svc := service.NewScultaService(r, assets)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := svc.Build(ctx, 1, "room"); err == nil || r.calls != 0 {
		t.Fatalf("取消后仍构建 %v", err)
	}
	_, _, err := svc.BuildForAgent(t.Context(), 1, "room")
	var e *errcode.Error
	if !errors.As(err, &e) || e.Code != errcode.ErrAssetTooLarge.Code || len(repo.rows) != 0 {
		t.Fatalf("未沿用上传限制 %v", err)
	}
}

func TestScultaRealModelsStored(t *testing.T) {
	bin := os.Getenv("TEST_SCULTA_BIN")
	if bin == "" {
		t.Skip("未指定本机 Sculta")
	}
	svc, repo, _ := newAssetTestService(config.Storage{})
	builder := service.NewScultaService(sculta.New(bin), svc)
	for _, p := range sculta.Presets() {
		t.Run(p.ID, func(t *testing.T) {
			v, err := builder.Build(t.Context(), 7, p.ID)
			if err != nil {
				t.Fatal(err)
			}
			if v.Size != p.Size || v.Name != p.Name || v.Preview == "" {
				t.Fatalf("错误的预设 %q", v.Name)
			}
		})
	}
	if len(repo.rows) != len(sculta.Presets()) {
		t.Fatal("模型未全部写入")
	}
}
