package sculta_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/sculta"
)

func TestFurnitureTemplates(t *testing.T) {
	for _, p := range []sculta.Preset{
		{ID: "counter", Name: "接待台", Size: [3]float64{2.4, 1.1, 0.8}},
		{ID: "bench", Name: "长椅", Size: [3]float64{1.8, 0.87, 0.62}},
		{ID: "shelf", Name: "陈列架", Size: [3]float64{1.2, 1.85, 0.42}},
	} {
		if got, ok := sculta.Lookup(p.ID); !ok || got != p {
			t.Errorf("缺少标准尺寸的 %s，实际 %+v", p.Name, got)
		}
	}
}

func TestRunnerUnavailableAndPresetContract(t *testing.T) {
	for _, binary := range []string{"off", filepath.Join(t.TempDir(), "missing-sculta")} {
		r := sculta.New(binary)
		s := r.Status(t.Context())
		if s.Available || s.CustomAvailable || s.Version != "" || s.Reason == "" || strings.Contains(s.Reason, binary) {
			t.Fatalf("不可用状态或路径泄露 %+v", s)
		}
		if _, err := r.Build(t.Context(), "room"); !errors.Is(err, sculta.ErrUnavailable) {
			t.Fatalf("未启用时仍接受建模 %v", err)
		}
		if len(s.Presets) != 8 {
			t.Fatalf("预设目录 %v", s.Presets)
		}
		for i, id := range []string{"room", "doorway", "stairs", "arch", "podium", "counter", "bench", "shelf"} {
			p, ok := sculta.Lookup(id)
			if !ok || p.ID != id || p.Name == "" || p != s.Presets[i] {
				t.Fatalf("预设不一致 %s %+v", id, p)
			}
			for _, v := range p.Size {
				if !(v > 0) {
					t.Fatalf("无效尺寸 %v", p)
				}
			}
		}
		s.Presets[0].Name = ""
		if r.Status(t.Context()).Presets[0].Name == "" {
			t.Fatal("状态返回了内部可变预设")
		}
		for _, id := range []string{"", "Room", "../room", "room\nbox(1,1,1)", "--help"} {
			if _, ok := sculta.Lookup(id); ok {
				t.Errorf("不能接受 %q", id)
			}
			if _, err := r.Build(t.Context(), id); !errors.Is(err, sculta.ErrInvalidPreset) {
				t.Errorf("%s 需先拒绝预设 %v", id, err)
			}
		}
	}
}

// fakeCLI 在独立的临时目录模拟受控程序，拒绝继承应用环境或省略文件系统隔离的调用。
func fakeCLI(t *testing.T, eval string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("假命令使用 POSIX shell")
	}
	exe := filepath.Join(t.TempDir(), "sculta")
	t.Setenv("TEST_SCULTA_SECRET", "dummy")
	body := `#!/bin/sh
set -eu
[ -z "${TEST_SCULTA_SECRET-}" ] || exit 4
if [ "$1" = "--test-warmup" ]; then exit 0; fi
if [ "$1" = "--version" ]; then echo probe >> "${0%/*}/probes"; echo 'sculta 0.4.6'; exit; fi
[ "$1" = "eval" ] || exit 5
case " $* " in *" --no-fs "*) ;; *) exit 6 ;; esac
case " $* " in *" --view quad "*) ;; *) exit 7 ;; esac
[ "$PWD" != "${0%/*}" ] || exit 8
cat > model.pipe
[ -s model.pipe ] || exit 9
` + eval + "\n"
	if err := os.WriteFile(exe, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	// macOS 可能在首次启动新写入的可执行文件时同步检查它。
	// 在开始计时前单独完成系统检查，不改变生产环境的探测时限。
	if runtime.GOOS == "darwin" {
		cmd := exec.CommandContext(t.Context(), exe, "--test-warmup")
		cmd.Env = []string{}
		if err := cmd.Run(); err != nil {
			t.Fatalf("预热临时测试脚本失败 %v", err)
		}
	}
	return exe
}

func writeFakeModel(t *testing.T, exe string) {
	t.Helper()
	doc := []byte(`{"asset":{"version":"2.0"}} `)
	b := make([]byte, 20+len(doc))
	copy(b, "glTF")
	binary.LittleEndian.PutUint32(b[4:], 2)
	binary.LittleEndian.PutUint32(b[8:], uint32(len(b)))
	binary.LittleEndian.PutUint32(b[12:], uint32(len(doc)))
	copy(b[16:], "JSON")
	copy(b[20:], doc)
	if err := os.WriteFile(filepath.Join(filepath.Dir(exe), "good.glb"), b, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestRunnerCachedProbeAndOutputIsolation(t *testing.T) {
	exe := fakeCLI(t, `cp "${0%/*}/good.glb" model.glb; cp "${0%/*}/good.png" preview.png`)
	writeFakeModel(t, exe)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	var pngOut bytes.Buffer
	if err := png.Encode(&pngOut, image.NewRGBA(image.Rect(0, 0, 512, 512))); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(exe)
	if err := os.WriteFile(filepath.Join(dir, "good.png"), pngOut.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	r := sculta.New(exe)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := r.Build(ctx, "stairs"); !errors.Is(err, context.Canceled) {
		t.Fatalf("已取消请求没有被拒绝 %v", err)
	}
	for range 3 {
		if s := r.Status(t.Context()); !s.Available || !s.CustomAvailable || len(s.Presets) != 8 {
			t.Fatalf("状态缓存异常 %+v", s)
		}
	}
	out, err := r.Build(t.Context(), "podium")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out.Preview, pngOut.Bytes()) || len(out.GLB) <= 20 {
		t.Fatal("构建未交付两个产物")
	}
	probes, err := os.ReadFile(filepath.Join(dir, "probes"))
	if err != nil || string(probes) != "probe\n" {
		t.Fatalf("重复探测 %q %v", probes, err)
	}
	assertClean(t, tmp)
}

func TestRunnerRejectsUnexpectedBinary(t *testing.T) {
	exe := fakeCLI(t, "exit 0")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\necho unexpected-program\n"), 0700); err != nil {
		t.Fatal(err)
	}
	r := sculta.New(exe)
	status := r.Status(t.Context())
	if status.Available || status.Version != "" || status.Reason == "" || strings.Contains(status.Reason, "unexpected-program") {
		t.Fatalf("不应信任未知程序的输出 %+v", status)
	}
	if _, err := r.Build(t.Context(), "room"); !errors.Is(err, sculta.ErrUnavailable) {
		t.Fatal(err)
	}
}

func TestRunnerFailedOutputs(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	exe := fakeCLI(t, `. "${0%/*}/mode"`)
	writeFakeModel(t, exe)
	r := sculta.New(exe)
	if s := r.Status(t.Context()); !s.Available || s.Version != "0.4.6" || s.Reason != "" {
		t.Fatalf("CLI 探测失败 %+v", s)
	}
	for _, row := range []struct{ name, command string }{
		{"nonzero", "echo private-stack >&2; exit 3"},
		{"empty", "exit 0"},
		{"damaged", "printf invalid > model.glb; printf invalid > preview.png"},
		{"outside", "ln -s /etc/hosts model.glb; touch preview.png"},
		{"oversized", `cp "${0%/*}/good.glb" model.glb; dd if=/dev/zero of=preview.png bs=1024 count=1025`},
		{"bad preview", `cp "${0%/*}/good.glb" model.glb; echo invalid > preview.png`},
	} {
		t.Run(row.name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(filepath.Dir(exe), "mode"), []byte(row.command+"\n"), 0600); err != nil {
				t.Fatal(err)
			}
			out, err := r.Build(t.Context(), "room")
			if out != nil || err == nil || strings.Contains(err.Error(), "private-stack") {
				t.Fatalf("泄露错误或接受损坏输出 %v", err)
			}
			assertClean(t, tmp)
		})
	}
}

func assertClean(t *testing.T, dir string) {
	t.Helper()
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 0 {
		t.Fatalf("工作目录未清理 %v %v", files, err)
	}
}

func TestRunnerConcurrencyCancellationAndTimeout(t *testing.T) {
	exe := fakeCLI(t, `touch "${0%/*}/ready-$$"; exec /bin/sleep 30`)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	r := sculta.New(exe)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	d, err := sculta.CompileDesign(json.RawMessage(archDesign))
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 2)
	go func() { _, e := r.Build(ctx, "doorway"); done <- e }()
	go func() { _, e := r.BuildCustom(ctx, d); done <- e }()
	until := time.Now().Add(8 * time.Second)
	for {
		files, err := filepath.Glob(filepath.Join(filepath.Dir(exe), "ready-*"))
		if err != nil {
			t.Fatal(err)
		}
		if len(files) == 2 {
			break
		}
		if time.Now().After(until) {
			t.Fatal("模拟构建任务未启动")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := r.Build(t.Context(), "arch"); !errors.Is(err, sculta.ErrBusy) {
		t.Fatalf("预设并发限制 %v", err)
	}
	if _, err := r.BuildCustom(t.Context(), d); !errors.Is(err, sculta.ErrBusy) {
		t.Fatalf("自定义组合并发限制 %v", err)
	}
	cancel()
	for range 2 {
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("未返回主动取消 %v", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("子进程未响应取消")
		}
	}
	timeout, stop := context.WithTimeout(t.Context(), 150*time.Millisecond)
	defer stop()
	if _, err := r.BuildCustom(timeout, d); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("超时未回收或未释放并发名额 %v", err)
	}
	assertClean(t, tmp)
}

func TestNativePresets(t *testing.T) {
	bin := os.Getenv("TEST_SCULTA_BIN")
	if bin == "" {
		if _, err := exec.LookPath("sculta"); err != nil {
			t.Skip("未安装原生 Sculta")
		}
	}
	r := sculta.New(bin)
	s := r.Status(t.Context())
	if !s.Available || s.Version == "" || len(s.Presets) != 8 {
		t.Fatalf("CLI 不可用 %+v", s)
	}
	t.Logf("Sculta %s", s.Version)
	for _, p := range s.Presets {
		t.Run(p.ID, func(t *testing.T) {
			out, err := r.Build(t.Context(), p.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(out.Preview) > 1<<20 {
				t.Fatalf("四视图超限 %d", len(out.Preview))
			}
			preview, err := png.Decode(bytes.NewReader(out.Preview))
			if err != nil || preview.Bounds().Dx() < 256 || preview.Bounds().Dy() < 256 {
				t.Fatalf("预览失败 %v", err)
			}
			verifySize(t, p, out.GLB)
			t.Logf("%s %v GLB %d B PNG %d B", p.Name, p.Size, len(out.GLB), len(out.Preview))
		})
	}
}

type nodeBounds struct{ min, max [3]float64 }

// Sculta 会让相似部件共用同一个 mesh。测量每个节点变换后的实际边界，避免漏算实例。
func measureNodes(t *testing.T, b []byte) map[string]nodeBounds {
	t.Helper()
	if len(b) < 20 || string(b[:4]) != "glTF" || binary.LittleEndian.Uint32(b[4:]) != 2 || int(binary.LittleEndian.Uint32(b[8:])) != len(b) {
		t.Fatal("GLB 头无效")
	}
	end := 20 + int(binary.LittleEndian.Uint32(b[12:]))
	if end > len(b) {
		t.Fatal("JSON 长度越界")
	}
	var doc struct {
		Nodes []struct {
			Name                       string
			Mesh                       int
			Scale                      *[3]float64
			Translation                [3]float64
			Rotation, Matrix, Children json.RawMessage
		}
		Meshes []struct {
			Primitives []struct{ Attributes struct{ Position int } }
		}
		Accessors []struct{ Min, Max [3]float64 }
	}
	if err := json.Unmarshal(b[20:end], &doc); err != nil {
		t.Fatal(err)
	}
	nodes := make(map[string]nodeBounds, len(doc.Nodes))
	for _, node := range doc.Nodes {
		if node.Rotation != nil || node.Matrix != nil || node.Children != nil || len(doc.Meshes[node.Mesh].Primitives) != 1 {
			t.Fatalf("节点 %s 有未测量的变换或图元", node.Name)
		}
		pos := doc.Accessors[doc.Meshes[node.Mesh].Primitives[0].Attributes.Position]
		scale := [3]float64{1, 1, 1}
		if node.Scale != nil {
			scale = *node.Scale
		}
		var box nodeBounds
		for axis, v := range scale {
			a := pos.Min[axis]*v + node.Translation[axis]
			b := pos.Max[axis]*v + node.Translation[axis]
			box.min[axis], box.max[axis] = min(a, b), max(a, b)
		}
		nodes[node.Name] = box
	}
	if len(nodes) != len(doc.Nodes) || len(nodes) == 0 {
		t.Fatal("GLB 节点为空或名称重复")
	}
	return nodes
}

// verifySize 用 glTF 导出的 POSITION 范围校验舞台 XYZ 三轴米制尺寸，防止几何和预设数据漂移。
func verifySize(t *testing.T, p sculta.Preset, b []byte) map[string]nodeBounds {
	t.Helper()
	nodes := measureNodes(t, b)
	switch p.ID {
	case "counter", "bench", "shelf":
		if len(nodes) < 5 {
			t.Errorf("%s 需保留独立构件，实际 %d", p.Name, len(nodes))
		}
	}
	minv, maxv := [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}, [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, a := range nodes {
		for i := range minv {
			minv[i] = min(minv[i], a.min[i])
			maxv[i] = max(maxv[i], a.max[i])
		}
	}
	for i, expect := range p.Size {
		if got := maxv[i] - minv[i]; math.Abs(got-expect) > 1e-4 {
			t.Errorf("%d 轴实际 %g，声明 %g", i, got, expect)
		}
	}
	if math.Abs(minv[1]) > 1e-4 {
		t.Errorf("模型未贴地 %v", minv)
	}
	return nodes
}
