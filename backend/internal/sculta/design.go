package sculta

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// ErrInvalidDesign 表示组合造型超出约束，或传入了未编译的设计。
var ErrInvalidDesign = errors.New("组合造型无效")

// Design 是已校验的组合造型。Size 为舞台坐标下的宽、高、深（米），脚本只供本包使用。
type Design struct {
	Size     [3]float64
	measured [3]float64
	script   string
}

type part struct {
	kind                string
	center, size, color [3]float64
	profile             []point
}

// CompileDesign 只编译受限结构化部件。文本、脚本、文件名和命令参数都不能进入构建程序。
func CompileDesign(raw json.RawMessage) (*Design, error) {
	// 32 个部件各用满 24 点仍有余量，在解析不可信数组之前先限制输入开销。
	if len(raw) > 128<<10 || !json.Valid(raw) {
		return nil, fmt.Errorf("%w：请提交有效的 JSON 对象，最多 128 KiB", ErrInvalidDesign)
	}
	fields, err := object(raw, "parts")
	if err != nil {
		return nil, fmt.Errorf("%w：顶层只允许一个 parts 字段", ErrInvalidDesign)
	}
	var items []json.RawMessage
	if json.Unmarshal(fields["parts"], &items) != nil || len(items) < 1 || len(items) > 32 {
		return nil, fmt.Errorf("%w：parts 需要 1–32 个部件", ErrInvalidDesign)
	}
	parts := make([]part, len(items))
	for i, item := range items {
		if err := parts[i].decode(item); err != nil {
			return nil, fmt.Errorf("%w：第 %d 个部件，%w", ErrInvalidDesign, i+1, err)
		}
	}
	size, origin := bounds(parts)
	for _, v := range size {
		if v > 30 {
			return nil, fmt.Errorf("%w：组合后宽、高、深各不能超过 30 米", ErrInvalidDesign)
		}
	}
	var script strings.Builder
	for i, p := range parts {
		p.write(&script, i, origin)
	}
	return &Design{Size: size, measured: size, script: script.String()}, nil
}

// object 区分大小写并拒绝重复键，避免默认 JSON 解码忽略未知字段或使用最后一个同名字段。
func object(raw json.RawMessage, allowed ...string) (map[string]json.RawMessage, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return nil, errors.New("需要对象")
	}
	fields := make(map[string]json.RawMessage, len(allowed))
	for d.More() {
		key, err := d.Token()
		k, ok := key.(string)
		if err != nil || !ok || !slices.Contains(allowed, k) || fields[k] != nil {
			return nil, errors.New("字段不受支持或重复")
		}
		var value json.RawMessage
		if err := d.Decode(&value); err != nil {
			return nil, errors.New("字段值无效")
		}
		fields[k] = value
	}
	return fields, nil
}

// vector 用切片保留维数，指针用于区分 null 和合法的零值。
func vector(raw json.RawMessage, dst []float64, low, high float64) bool {
	var nums []*float64
	if json.Unmarshal(raw, &nums) != nil || len(nums) != len(dst) {
		return false
	}
	for i, v := range nums {
		if v == nil || *v < low || *v > high {
			return false
		}
		dst[i] = *v
	}
	return true
}

func (p *part) decode(raw json.RawMessage) error {
	m, err := object(raw, "kind", "center", "size", "color", "profile")
	if err != nil {
		return err
	}
	if json.Unmarshal(m["kind"], &p.kind) != nil || p.kind == "" {
		return errors.New("需要 kind")
	}
	if !vector(m["center"], p.center[:], -30, 30) {
		return errors.New("center 需要三个 -30 至 30 米的坐标")
	}
	if !vector(m["size"], p.size[:], 0.01, 30) {
		return errors.New("size 需要三个 0.01 至 30 米的尺寸")
	}
	p.color = [3]float64{0.8, 0.81, 0.82}
	if m["color"] != nil && !vector(m["color"], p.color[:], 0, 1) {
		return errors.New("color 需要三个 0 至 1 的分量")
	}
	return p.checkKind(m["profile"])
}

func (p *part) checkKind(profile json.RawMessage) error {
	if p.kind != "extrude" && profile != nil {
		return errors.New("只有 extrude 可设置 profile")
	}
	switch p.kind {
	case "box":
	case "cylinder":
		if p.size[0] != p.size[2] {
			return errors.New("圆柱的宽和深必须相同")
		}
	case "sphere":
		if p.size[0] != p.size[2] || p.size[0] != p.size[1] {
			return errors.New("球体的宽、高、深必须相同")
		}
	case "extrude":
		points, err := parseProfile(profile)
		if err != nil {
			return err
		}
		p.profile = points
	default:
		return errors.New("kind 仅支持 box、cylinder、sphere、extrude")
	}
	return nil
}

// 各图元都占满其局部边界框。以整件的水平中心和底部作为放置原点，消去离原点较远时的浮点尾差。
func bounds(parts []part) (size, origin [3]float64) {
	for axis := range size {
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range parts {
			half := p.size[axis] / 2
			lo = min(lo, p.center[axis]-half)
			hi = max(hi, p.center[axis]+half)
		}
		size[axis] = math.Round((hi-lo)*1e9) / 1e9
		origin[axis] = (lo + hi) / 2
		if axis == 1 {
			origin[axis] = lo
		}
	}
	return size, origin
}

func scalar(n float64) string { return strconv.FormatFloat(n, 'f', -1, 64) }

// write 将导演台的 (x,y,z) 映射到 Sculta 的 (x,-z,y)。命令与标识符全部由服务端生成。
func (p part) write(s *strings.Builder, index int, origin [3]float64) {
	w, h, d := p.size[0], p.size[1], p.size[2]
	fmt.Fprintf(s, "part%d = ", index)
	switch p.kind {
	case "box":
		fmt.Fprintf(s, "box(%s,%s,%s)", scalar(w), scalar(d), scalar(h))
	case "cylinder":
		fmt.Fprintf(s, "cyl(%s,%s,segs=32)", scalar(w/2), scalar(h))
	case "sphere":
		fmt.Fprintf(s, "sphere(%s,segs=32,rings=16)", scalar(w/2))
	case "extrude":
		s.WriteString("extrude2d([")
		for i, q := range p.profile {
			if i > 0 {
				s.WriteByte(',')
			}
			fmt.Fprintf(s, "(%s,%s)", scalar((q[0]-0.5)*w), scalar((q[1]-0.5)*h))
		}
		fmt.Fprintf(s, "],%s,%s) | rot(90,0,0)", scalar(-d/2), scalar(d/2))
	}
	fmt.Fprintf(s, " | move(%s,%s,%s) | color(%s,%s,%s)\n",
		scalar(p.center[0]-origin[0]), scalar(origin[2]-p.center[2]), scalar(p.center[1]-origin[1]),
		scalar(p.color[0]), scalar(p.color[1]), scalar(p.color[2]))
}
