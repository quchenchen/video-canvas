package sculta

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var (
	// ErrUnavailable 表示功能已关闭或服务端没有可执行的本机 Sculta。
	ErrUnavailable = errors.New("服务器未启用 Sculta 或服务不可用")
	// ErrInvalidPreset 表示请求未命中内置预设。
	ErrInvalidPreset = errors.New("未知的 Sculta 预设")
	// ErrBusy 表示建模并发名额已满，调用方可稍后重试。
	ErrBusy = errors.New("建模服务正在处理其他任务")
)

const (
	maxPreview   = 1 << 20
	maxGLB       = 50 << 20
	probeTTL     = 30 * time.Second
	buildTimeout = 15 * time.Second
)

// Status 只返回可展示的版本和诊断信息，不泄露宿主机路径和外部进程输出。
type Status struct {
	Available       bool     `json:"available"`
	CustomAvailable bool     `json:"customAvailable"`
	Version         string   `json:"version"`
	Reason          string   `json:"reason"`
	Presets         []Preset `json:"presets"`
}

// Output 是同一次建模得到的自包含 GLB 和四视图 PNG。
type Output struct {
	GLB     []byte
	Preview []byte
}

// Runner 共享建模并发配额和短期 CLI 探测结果。每次建模在独立临时目录执行。
type Runner struct {
	binary  string
	slots   chan struct{}
	probing chan struct{}
	cached  capability
}

type capability struct {
	path, version, reason string
	until                 time.Time
}

// New 接受管理员指定的二进制路径。未设置时仅查找 PATH，off 明确关闭，不下载程序。
func New(binary string) *Runner {
	name := strings.TrimSpace(binary)
	if name == "" {
		name = "sculta"
	}
	return &Runner{binary: name, slots: make(chan struct{}, 2), probing: make(chan struct{}, 1)}
}

// Status 给导演台和小镜提供同一份可用性信息及全部预设。
func (r *Runner) Status(ctx context.Context) Status {
	c := r.current(ctx)
	return Status{Available: c.path != "", CustomAvailable: c.path != "", Version: c.version, Reason: c.reason, Presets: Presets()}
}

func (r *Runner) current(ctx context.Context) capability {
	if r == nil || r.binary == "" || r.binary == "off" {
		return capability{reason: "服务器已关闭 Sculta，可手动布景或导入 GLB"}
	}
	select {
	case r.probing <- struct{}{}:
		defer func() { <-r.probing }()
	case <-ctx.Done():
		return capability{reason: "Sculta 检测已取消"}
	}
	if time.Now().Before(r.cached.until) {
		return r.cached
	}
	c := probe(ctx, r.binary)
	// 单个请求取消不应污染后续请求的能力状态。
	if ctx.Err() == nil {
		c.until = time.Now().Add(probeTTL)
		r.cached = c
	}
	return c
}

var versionLine = regexp.MustCompile(`^sculta ([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?)$`)

func probe(ctx context.Context, name string) capability {
	path, err := exec.LookPath(name)
	if err != nil {
		return capability{reason: "服务器未找到 Sculta，可手动布景或导入 GLB"}
	}
	path, err = filepath.Abs(path)
	if err == nil {
		timeout, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		cmd := command(timeout, path, probeVersion)
		var line versionBuffer
		cmd.Stdout = &line
		if cmd.Run() == nil {
			if match := versionLine.FindStringSubmatch(strings.TrimSpace(line.String())); match != nil {
				return capability{path: path, version: match[1]}
			}
		}
	}
	return capability{reason: "服务器的 Sculta 版本检测失败，可手动布景或导入 GLB"}
}

// 版本探测仅需一行，避免误配置的程序无限写入内存。
type versionBuffer struct{ strings.Builder }

func (b *versionBuffer) Write(p []byte) (int, error) {
	if len(p)+b.Len() > 128 {
		return 0, errors.New("收到的 Sculta 版本信息过长")
	}
	return b.Builder.Write(p)
}

type action uint8

const (
	probeVersion action = iota
	buildModel
)

// command 仅接受由配置解析的本机程序和两类固定调用，不走 shell，也不传递应用环境变量。
func command(ctx context.Context, path string, op action) *exec.Cmd {
	var cmd *exec.Cmd
	if op == buildModel {
		cmd = exec.CommandContext(ctx, path, "eval", "--scene", "--unit", "m", "--strict", "--no-fs",
			"--out", "model.glb", "--render", "preview.png", "--view", "quad", "--size", "512", "-")
	} else {
		cmd = exec.CommandContext(ctx, path, "--version")
	}
	cmd.Env = []string{}
	cmd.WaitDelay = 500 * time.Millisecond
	return cmd
}

// Build 仅执行预设编号对应的固定脚本。超时、取消或任一产物异常都丢弃整组文件。
func (r *Runner) Build(ctx context.Context, presetID string) (*Output, error) {
	d, ok := lookup(presetID)
	if !ok {
		return nil, ErrInvalidPreset
	}
	return r.build(ctx, d.script)
}

// BuildCustom 仅接受 CompileDesign 产生的完整设计，禁止调用方单独指定或替换尺寸。
func (r *Runner) BuildCustom(ctx context.Context, design *Design) (*Output, error) {
	if design == nil || design.script == "" || design.Size != design.measured {
		return nil, ErrInvalidDesign
	}
	return r.build(ctx, design.script)
}

// build 对预设与组合建模应用同一并发、超时、目录隔离及产物检查。
func (r *Runner) build(ctx context.Context, script string) (*Output, error) {
	c := r.current(ctx)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c.path == "" {
		return nil, ErrUnavailable
	}
	select {
	case r.slots <- struct{}{}:
		defer func() { <-r.slots }()
	default:
		return nil, ErrBusy
	}
	dir, err := os.MkdirTemp("", "vc-sculta-*")
	if err != nil {
		return nil, fmt.Errorf("创建 Sculta 工作目录: %w", err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, buildTimeout)
	defer cancel()
	cmd := command(ctx, c.path, buildModel)
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(script)
	err = cmd.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, fmt.Errorf("执行 Sculta 建模: %w", err)
	}
	return readOutput(dir)
}

// readOutput 先检查文件大小、容器和可解码的预览，入库前再由统一素材服务校验 GLB 内容。
func readOutput(dir string) (*Output, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("打开 Sculta 工作目录: %w", err)
	}
	defer root.Close()
	b, err := readFile(root, "model.glb", maxGLB)
	if err != nil {
		return nil, err
	}
	if len(b) < 20 || string(b[:4]) != "glTF" || binary.LittleEndian.Uint32(b[4:]) != 2 || int(binary.LittleEndian.Uint32(b[8:])) != len(b) {
		return nil, errors.New("收到无效的 Sculta GLB")
	}
	preview, err := readFile(root, "preview.png", maxPreview)
	if err != nil {
		return nil, err
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(preview))
	if err != nil || cfg.Width != 512 || cfg.Height != 512 {
		return nil, errors.New("收到无效的 Sculta 四视图")
	}
	if _, err := png.Decode(bytes.NewReader(preview)); err != nil {
		return nil, fmt.Errorf("解码 Sculta 四视图: %w", err)
	}
	return &Output{GLB: b, Preview: preview}, nil
}

func readFile(root *os.Root, name string, maxSize int64) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, fmt.Errorf("检查 Sculta 产物: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxSize {
		return nil, errors.New("收到的 Sculta 产物类型或大小不合法")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, fmt.Errorf("打开 Sculta 产物: %w", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	if err != nil {
		return nil, fmt.Errorf("读取 Sculta 产物: %w", err)
	}
	if int64(len(data)) != info.Size() {
		return nil, errors.New("读取时 Sculta 产物大小变化")
	}
	return data, nil
}
