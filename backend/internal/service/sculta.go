package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/png"
	"strconv"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/sculta"
)

// ScultaRunner 只接受目录中的预设，不接收脚本、路径或远端地址。
type ScultaRunner interface {
	// Status 查询后端当前可以使用的引擎和预设。
	Status(context.Context) sculta.Status
	// Build 生成自包含 GLB 与四视图 PNG。
	Build(context.Context, string) (*sculta.Output, error)
}

// customScultaRunner 只接收服务端已校验的组合设计，旧引擎仍可提供预设构建。
type customScultaRunner interface {
	BuildCustom(context.Context, *sculta.Design) (*sculta.Output, error)
}

// ScultaAssetWriter 复用普通模型上传的归属、限额、内容校验和存储策略。
type ScultaAssetWriter interface {
	// Upload 以当前用户的身份登记一份模型素材。
	Upload(context.Context, uint64, UploadInput) (*model.AssetView, error)
}

// ScultaService 是小镜和导演台共用的建模入口，不直接写画布。
type ScultaService struct {
	runner ScultaRunner
	assets ScultaAssetWriter
}

// NewScultaService 绑定受限预设构建器和素材服务。
func NewScultaService(runner ScultaRunner, assets ScultaAssetWriter) *ScultaService {
	return &ScultaService{runner: runner, assets: assets}
}

// ScultaView 只将 AssetID 与尺寸写入舞台，预览、地址留在当前界面。
type ScultaView struct {
	AssetID string     `json:"assetId"`
	URL     string     `json:"url"`
	Name    string     `json:"name"`
	Size    [3]float64 `json:"size"`
	Preview string     `json:"preview"`
}

// Status 返回预设和本地引擎状态，未安装也能正常打开导演台。
func (s *ScultaService) Status(ctx context.Context) sculta.Status {
	status := s.runner.Status(ctx)
	status.CustomAvailable = status.Available && s.SupportsCustom()
	return status
}

// SupportsCustom 说明服务端是否实现了自定义几何。实际调用还需检查当前引擎可用性。
func (s *ScultaService) SupportsCustom() bool {
	_, ok := s.runner.(customScultaRunner)
	return ok
}

// BuildCustomForAgent 归一化后的组合模型作为一件道具放置，不把脚本、几何数组或图片写入画布。
func (s *ScultaService) BuildCustomForAgent(ctx context.Context, userID uint64, design *sculta.Design) (string, [3]float64, error) {
	if userID == 0 {
		return "", [3]float64{}, errcode.ErrUnauthorized
	}
	if design == nil {
		return "", [3]float64{}, scultaBuildError(sculta.ErrInvalidDesign)
	}
	runner, ok := s.runner.(customScultaRunner)
	if !ok {
		return "", [3]float64{}, errcode.ErrScultaUnavailable
	}
	modelSpec := sculta.Preset{Name: "自定义白模", Size: design.Size}
	v, err := s.register(ctx, userID, modelSpec, false, func() (*sculta.Output, error) {
		return runner.BuildCustom(ctx, design)
	})
	if err != nil {
		return "", [3]float64{}, err
	}
	return v.AssetID, v.Size, nil
}

// Available 为小镜的舞台摘要提供和界面一致的能力判断。
func (s *ScultaService) Available(ctx context.Context) bool {
	return s.Status(ctx).Available
}

// BuildForAgent 只向画布操作交付服务端生成的模型 ID 和尺寸，避免将图片或地址放入模型上下文。
func (s *ScultaService) BuildForAgent(ctx context.Context, userID uint64, presetID string) (string, [3]float64, error) {
	v, err := s.build(ctx, userID, presetID, false)
	if err != nil {
		return "", [3]float64{}, err
	}
	return v.AssetID, v.Size, nil
}

// Build 为当前用户创建一个模型素材。四视图供放置前预览，不再作为图片素材登记。
func (s *ScultaService) Build(ctx context.Context, userID uint64, presetID string) (*ScultaView, error) {
	return s.build(ctx, userID, presetID, true)
}

// build 先校验预设和两种产物，避免在模型无效或预览失败时新增素材。
func (s *ScultaService) build(ctx context.Context, userID uint64, presetID string, preview bool) (*ScultaView, error) {
	if userID == 0 {
		return nil, errcode.ErrUnauthorized
	}
	preset, ok := sculta.Lookup(presetID)
	if !ok {
		return nil, errcode.ErrInvalidParams.WithMsg("请选择可用的 Sculta 预设")
	}
	return s.register(ctx, userID, preset, preview, func() (*sculta.Output, error) {
		return s.runner.Build(ctx, preset.ID)
	})
}

// register 预设与自定义模型共用取消保护、文件校验和用户素材登记。
func (s *ScultaService) register(ctx context.Context, userID uint64, preset sculta.Preset, preview bool, build func() (*sculta.Output, error)) (*ScultaView, error) {
	if err := ctx.Err(); err != nil {
		return nil, scultaBuildError(err)
	}
	out, err := build()
	if err != nil {
		return nil, scultaBuildError(err)
	}
	if err := ctx.Err(); err != nil {
		return nil, scultaBuildError(err)
	}
	if !validScultaOutput(out) {
		return nil, errcode.ErrScultaBuild
	}
	// 只有服务端内置的名称可参与文件名。写入走标准素材管线，保留现有权限和限额判断。
	asset, err := s.assets.Upload(ctx, userID, UploadInput{FileName: preset.Name + ".glb", Body: bytes.NewReader(out.GLB), Size: int64(len(out.GLB))})
	if err != nil {
		return nil, err
	}
	if asset == nil || asset.ID == 0 || asset.Kind != assetKindModel3D {
		return nil, errcode.ErrScultaBuild
	}
	v := &ScultaView{AssetID: strconv.FormatUint(asset.ID, 10), URL: asset.URL, Name: preset.Name, Size: preset.Size}
	if preview {
		v.Preview = "data:image/png;base64," + base64.StdEncoding.EncodeToString(out.Preview)
	}
	return v, nil
}

// validScultaOutput 限定返回数据的类型和尺寸，外部引擎返回的内容不能直接入库。
func validScultaOutput(out *sculta.Output) bool {
	if out == nil || len(out.Preview) > 1<<20 || validateGLB(bytes.NewReader(out.GLB), int64(len(out.GLB))) != nil {
		return false
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(out.Preview))
	if err != nil || cfg.Width > 4096 || cfg.Height > 4096 {
		return false
	}
	_, err = png.Decode(bytes.NewReader(out.Preview))
	return err == nil
}

// scultaBuildError 避免向前端和模型泄露命令行、内部路径和子进程输出。
func scultaBuildError(err error) error {
	switch {
	case errors.Is(err, sculta.ErrInvalidDesign):
		return errcode.ErrInvalidParams.WithMsg("请检查自定义白模的部件、尺寸和轮廓")
	case errors.Is(err, sculta.ErrInvalidPreset):
		return errcode.ErrInvalidParams.WithMsg("请选择可用的 Sculta 预设")
	case errors.Is(err, sculta.ErrUnavailable):
		return errcode.ErrScultaUnavailable
	case errors.Is(err, sculta.ErrBusy):
		return errcode.ErrTooManyReqs.WithMsg("Sculta 正在建模，请稍后重试")
	case errors.Is(err, context.DeadlineExceeded):
		return errcode.ErrScultaTimeout
	case errors.Is(err, context.Canceled):
		return errcode.ErrScultaCanceled
	default:
		return errcode.ErrScultaBuild
	}
}
