package sculta_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"math"
	"os"
	"os/exec"
	"strings"
	"testing"

	"video-canvas/internal/sculta"
)

const archDesign = `{"parts":[
 {"kind":"box","size":[6,0.2,2],"center":[10,-1.9,7],"color":[0.8,0.76,0.68]},
 {"kind":"box","size":[5,0.2,1.4],"center":[10,-1.7,6.7]},
 {"kind":"box","size":[4,0.2,1],"center":[10,-1.5,6.5]},
 {"kind":"cylinder","size":[0.6,2.4,0.6],"center":[8.5,-0.2,6.5]},
 {"kind":"cylinder","size":[0.6,2.4,0.6],"center":[11.5,-0.2,6.5]},
 {"kind":"extrude","center":[10,1.9,6.5],"size":[3.6,1.8,0.54],"profile":[[0,0],[0.17,0],[0.17,0.35],[0.5,0.8],[0.83,0.35],[0.83,0],[1,0],[1,0.45],[0.5,1],[0,0.45]]},
 {"kind":"sphere","center":[10,3,6.5],"size":[0.4,0.4,0.4]}]}`

const cube = `{"kind":"box","center":[0,0,0],"size":[1,1,1]}`

func pile(count int) string {
	return `{"parts":[` + strings.TrimSuffix(strings.Repeat(cube+",", count), ",") + `]}`
}

func TestCompileDesign(t *testing.T) {
	for _, row := range []struct {
		raw  string
		size [3]float64
	}{
		{archDesign, [3]float64{6, 5.2, 2}},
		{pile(32), [3]float64{1, 1, 1}},
		{`{"parts":[{"kind":"box","center":[-30,30,0],"size":[0.01,30,26],"color":[0,1,0.7]}]}`, [3]float64{0.01, 30, 26}},
		{`{"parts":[{"kind":"extrude","center":[0,0,0],"size":[3,1,2],"profile":[[0,0],[0.5,1],[1,0]]}]}`, [3]float64{3, 1, 2}},
	} {
		d, err := sculta.CompileDesign(json.RawMessage(row.raw))
		if err != nil || d.Size != row.size {
			t.Fatalf("设计不匹配 %v %v", d, err)
		}
	}
}

func TestRejectInvalidDesign(t *testing.T) {
	invalid := []string{pile(0), pile(33), pile(1) + pile(1), `null`, `{"parts":null}`, `{"parts":[null]}`, `{"parts":[],"parts":[` + cube + `]}`, `{"raw":"eval","parts":[` + cube + `]}`, `{"parts":[` + cube + `,{"kind":"box","center":[30,0,0],"size":[1,1,1]}]}`}
	for _, pair := range [][2]string{
		{"box", "cylinder\")\nnode=load('foo')"}, {"box", "cyl"}, {"center", "Center"}, {"center", "x"}, {"size", "radius"},
		{`"center"`, `"center":[1,2,3],"center"`}, {"[0,0,0]", "null"}, {"[0,0,0]", "[null,0,0]"}, {"[0,0,0]", "[1,2,3,4]"}, {"[0,0,0]", "[31,0,0]"},
		{"[1,1,1]", "[1,1]"}, {"[1,1,1]", "[1,1,0]"}, {"[1,1,1]", "[0.00999,1,1]"}, {"[1,1,1]", "[1,1,-1]"}, {"[1,1,1]", "[1,1,30.001]"}, {"[1,1,1]", "[1,1,1e309]"},
	} {
		invalid = append(invalid, strings.Replace(pile(1), pair[0], pair[1], 1))
	}
	for _, extra := range []string{`"color":null`, `"color":[-1,0,0]`, `"color":[1,2,1]`, `"color":[1,0]`, `"profile":null`, `"script":"box(4,4,4)"`, `"rotation":[1,2,3]`} {
		invalid = append(invalid, strings.Replace(pile(1), "}]", ","+extra+"}]", 1))
	}
	for _, kind := range []string{"sphere", "cylinder"} {
		invalid = append(invalid, fmt.Sprintf(`{"parts":[{"kind":%q,"center":[0,0,0],"size":[2,1,1]}]}`, kind))
	}
	for i, raw := range invalid {
		d, err := sculta.CompileDesign(json.RawMessage(raw))
		if d != nil || !errors.Is(err, sculta.ErrInvalidDesign) {
			t.Errorf("无效输入 %d 通过 %s %v", i, raw, err)
		}
	}
}

func TestRejectInvalidProfile(t *testing.T) {
	for _, profile := range []string{
		`null`, `[]`, `[[0,0],[1,1]]`, `[[0,0],[1,1],[0,0]]`, `[[0,0],[1,0],[1,1],[0,0]]`,
		`[[0,0],[1,0],[1,0.5]]`, `[[0,0],[0.7,0],[0,1]]`, `[[0,0],[1,1],[0,1],[1,0.1]]`,
		`[[0,0],[1,0],[0.5,0],[0,1]]`, `[[0,0],[1,0],[0.5,0.00000000001],[0,1]]`,
		`[[0,0],[1,0],[1,1],[0.5,0],[0,1]]`, `[[0,0],[1,0],[1,1,0]]`, `[[0,0],[1,0],[null,1]]`,
		`[[0,-0.1],[1,1],[0,1]]`, `[[0,0],[1.01,1],[0,1]]`, "[" + strings.Repeat("[0,0],", 24) + "[1,1]]",
	} {
		raw := fmt.Sprintf(`{"parts":[{"kind":"extrude","center":[0,0,0],"size":[1,1,1],"profile":%s}]}`, profile)
		if _, err := sculta.CompileDesign(json.RawMessage(raw)); !errors.Is(err, sculta.ErrInvalidDesign) {
			t.Errorf("无效轮廓 %s %v", profile, err)
		}
	}
	if _, err := sculta.CompileDesign(json.RawMessage(strings.Replace(pile(1), "box", "extrude", 1))); !errors.Is(err, sculta.ErrInvalidDesign) {
		t.Fatal("缺少轮廓")
	}
}

func TestBuildCustomRejectsForgedDesign(t *testing.T) {
	r := sculta.New("off")
	if r.Status(t.Context()).CustomAvailable {
		t.Fatal("已关闭建模")
	}
	d, err := sculta.CompileDesign(json.RawMessage(archDesign))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.BuildCustom(t.Context(), d); !errors.Is(err, sculta.ErrUnavailable) {
		t.Fatal(err)
	}
	d.Size[0] = 10
	for _, bad := range []*sculta.Design{nil, {}, {Size: [3]float64{1, 1, 1}}, d} {
		if _, err = r.BuildCustom(t.Context(), bad); !errors.Is(err, sculta.ErrInvalidDesign) {
			t.Fatal("伪造设计通过", err)
		}
	}
}

func TestNativeCustomArch(t *testing.T) {
	bin := os.Getenv("TEST_SCULTA_BIN")
	if bin == "" {
		if _, err := exec.LookPath("sculta"); err != nil {
			t.Skip("没有本机 Sculta")
		}
	}
	r := sculta.New(bin)
	if !r.Status(t.Context()).CustomAvailable {
		t.Fatal("已安装的 CLI 应可访问组合建模")
	}
	d, err := sculta.CompileDesign(json.RawMessage(archDesign))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err = r.BuildCustom(ctx, d); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	out, err := r.BuildCustom(t.Context(), d)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := png.Decode(bytes.NewReader(out.Preview)); err != nil {
		t.Fatal(err)
	}
	nodes := verifySize(t, sculta.Preset{Size: d.Size}, out.GLB)
	if len(nodes) != 7 {
		t.Fatalf("模型构件数量不符 %d", len(nodes))
	}
	for i, want := range [][3]float64{{0, 0.1, 0}, {0, 0.3, -0.3}, {0, 0.5, -0.5}, {-1.5, 1.8, -0.5}, {1.5, 1.8, -0.5}, {0, 3.9, -0.5}, {0, 5, -0.5}} {
		bounds := nodes[fmt.Sprintf("part%d", i)]
		for axis, v := range want {
			if got := (bounds.min[axis] + bounds.max[axis]) / 2; math.Abs(got-v) > 1e-4 {
				t.Errorf("构件 %d 轴 %d 中心 %g，期望 %g", i, axis, got, v)
			}
		}
	}
}
