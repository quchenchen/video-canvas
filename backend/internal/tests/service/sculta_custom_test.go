package service_test

import (
	"context"
	"errors"
	"os"
	"strconv"
	"testing"

	"video-canvas/internal/config"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/sculta"
	"video-canvas/internal/service"
)

type designRunner struct{ fakeScultaRunner }

func (r *designRunner) BuildCustom(_ context.Context, _ *sculta.Design) (*sculta.Output, error) {
	r.calls++
	return r.output, r.err
}

func customFixture(t *testing.T) *sculta.Design {
	t.Helper()
	design, err := sculta.CompileDesign([]byte(`{"parts":[{"kind":"box","center":[0,0.25,0],"size":[3,0.5,1]},{"kind":"cylinder","center":[0,1,0],"size":[0.5,1,0.5]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	return design
}

func TestScultaCustomCapabilitiesAndRegistration(t *testing.T) {
	assets, repo, store := newAssetTestService(config.Storage{})
	runner := &designRunner{}
	runner.output = &sculta.Output{GLB: validTestGLB(t), Preview: assetTestPNG(t, 2, 2)}
	svc := service.NewScultaService(runner, assets)
	if !svc.SupportsCustom() || !svc.Status(t.Context()).CustomAvailable {
		t.Fatal("未发布自定义白模能力")
	}
	design := customFixture(t)
	id, size, err := svc.BuildCustomForAgent(t.Context(), 42, design)
	if err != nil {
		t.Fatal(err)
	}
	num, err := strconv.ParseUint(id, 10, 64)
	if err != nil || num == 0 || size != [3]float64{3, 1.5, 1} || runner.calls != 1 {
		t.Fatalf("组合模型尺寸或构建次数有误 %v %v %d", id, size, runner.calls)
	}
	a := repo.rows[num]
	if a == nil || a.UserID != 42 || a.Kind != "model3d" || len(store.objects) != 1 {
		t.Fatalf("未按用户身份入库 %+v", a)
	}
	// 老版本构建器只能生成固定预设，不能把请求替换成任意相似预设。
	legacy := service.NewScultaService(&runner.fakeScultaRunner, assets)
	if legacy.SupportsCustom() || legacy.Status(t.Context()).CustomAvailable {
		t.Fatal("旧版误报自定义能力")
	}
	_, _, err = legacy.BuildCustomForAgent(t.Context(), 42, design)
	if err == nil || runner.calls != 1 || len(repo.rows) != 1 {
		t.Fatal("错误触发了预设构建")
	}
}

func TestScultaCustomFailureNeverRegisters(t *testing.T) {
	design := customFixture(t)
	for _, tc := range []struct {
		name   string
		uid    uint64
		design *sculta.Design
		err    error
		calls  int
		code   int
	}{
		{"无用户", 0, design, nil, 0, errcode.ErrUnauthorized.Code},
		{"空设计", 7, nil, nil, 0, errcode.ErrInvalidParams.Code},
		{"组合不合法", 7, design, sculta.ErrInvalidDesign, 1, errcode.ErrInvalidParams.Code},
		{"建模不可用", 7, design, sculta.ErrUnavailable, 1, errcode.ErrScultaUnavailable.Code},
		{"产物缺失", 7, design, nil, 1, errcode.ErrScultaBuild.Code},
		{"取消", 7, design, context.Canceled, 1, errcode.ErrScultaCanceled.Code},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assets, repo, store := newAssetTestService(config.Storage{})
			r := &designRunner{}
			r.err = tc.err
			svc := service.NewScultaService(r, assets)
			if tc.err != nil && svc.Status(t.Context()).CustomAvailable {
				t.Fatal("失效服务不能报告可用")
			}
			id, size, err := svc.BuildCustomForAgent(t.Context(), tc.uid, tc.design)
			var e *errcode.Error
			if !errors.As(err, &e) || e.Code != tc.code || id != "" || size != [3]float64{} || len(repo.rows) != 0 || len(store.objects) != 0 || r.calls != tc.calls {
				t.Fatalf("异常登记或错误映射错误 %v %d", err, r.calls)
			}
		})
	}
}

func TestScultaCustomNativeAsset(t *testing.T) {
	bin := os.Getenv("TEST_SCULTA_BIN")
	if bin == "" {
		t.Skip("未指定本机 Sculta")
	}
	assets, repo, _ := newAssetTestService(config.Storage{})
	svc := service.NewScultaService(sculta.New(bin), assets)
	if !svc.Status(t.Context()).CustomAvailable {
		t.Fatal("本站建模服务未发布组合能力")
	}
	id, size, err := svc.BuildCustomForAgent(t.Context(), 23, customFixture(t))
	if err != nil || id == "" || size != [3]float64{3, 1.5, 1} || len(repo.rows) != 1 {
		t.Fatalf("原生建模或素材校验失败 %q %v %v", id, size, err)
	}
}
