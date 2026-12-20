// Package sculta 为导演台提供受控的本机 Sculta 建模及四视图预览。
package sculta

// Preset 包含场景中新增模型所需的名称和 glTF 坐标系下的宽、高、深（米）。
type Preset struct {
	ID   string     `json:"id"`
	Name string     `json:"name"`
	Size [3]float64 `json:"size"`
}

// 预设由编号选择，组合造型另由 CompileDesign 编译。调用方都不能指定脚本、路径或命令参数。
type definition struct {
	preset Preset
	script string
}

func catalog() []definition {
	return []definition{
		{Preset{"room", "室内布景", [3]float64{6, 3, 4}}, room},
		{Preset{"doorway", "门框", [3]float64{2, 2.6, 0.32}}, doorway},
		{Preset{"stairs", "台阶", [3]float64{2.4, 1.2, 2.4}}, stairs},
		{Preset{"arch", "拱门", [3]float64{3, 3.5, 0.5}}, arch},
		{Preset{"podium", "展台", [3]float64{2, 1, 1.4}}, podium},
		{Preset{"counter", "接待台", [3]float64{2.4, 1.1, 0.8}}, counter},
		{Preset{"bench", "长椅", [3]float64{1.8, 0.87, 0.62}}, bench},
		{Preset{"shelf", "陈列架", [3]float64{1.2, 1.85, 0.42}}, shelf},
	}
}

// Presets 返回稳定展示顺序的预设副本，供导演台与小镜共用。
func Presets() []Preset {
	list := catalog()
	out := make([]Preset, len(list))
	for i, item := range list {
		out[i] = item.preset
	}
	return out
}

// Lookup 精确匹配预设编号，不接受自由文本。
func Lookup(id string) (Preset, bool) {
	d, ok := lookup(id)
	return d.preset, ok
}

func lookup(id string) (definition, bool) {
	for _, d := range catalog() {
		if d.preset.ID == id {
			return d, true
		}
	}
	return definition{}, false
}

// Sculta 脚本以 Z 为竖直方向。房间预留正面和右侧的拍摄空间，后墙带窗洞和窗台。
const room = `
floor = box(6,4,0.06,at=(0,0,0.03)) | color(0.62,0.63,0.64)
west = box(0.12,3.88,2.94,at=(-2.94,-0.06,1.53)) | color(0.75,0.78,0.8)
left = box(2.4,0.12,2.94,at=(-1.8,1.94,1.53)) | color(0.87,0.85,0.81)
right = box(1.2,0.12,2.94,at=(2.4,1.94,1.53)) | color(0.87,0.85,0.81)
low = box(2.4,0.12,0.84,at=(0.6,1.94,0.48)) | color(0.87,0.85,0.81)
high = box(2.4,0.12,0.6,at=(0.6,1.94,2.7)) | color(0.87,0.85,0.81)
sill = box(2.6,0.18,0.06,at=(0.6,1.79,0.87)) | color(0.51,0.55,0.58)
frame = box(0.055,0.055,1.5,at=(0.6,1.94,1.65)) | color(0.37,0.43,0.48)
`

const doorway = `
jamb_l = box(0.16,0.22,2.42,at=(-0.87,0,1.21)) | color(0.68,0.7,0.71)
jamb_r = box(0.16,0.22,2.42,at=(0.87,0,1.21)) | color(0.68,0.7,0.71)
lintel = box(2,0.32,0.18,at=(0,0,2.51)) | color(0.78,0.79,0.8)
reveal_l = box(0.07,0.05,2.42,at=(-0.92,-0.135,1.21)) | color(0.46,0.5,0.54)
reveal_r = box(0.07,0.05,2.42,at=(0.92,-0.135,1.21)) | color(0.46,0.5,0.54)
`

// 8 级等距梯段，踏面 30 cm、踢面 15 cm，浅色前缘便于分辨踏步。
const stairs = `
flight = [box(2.4,0.3,0.15*(i+1)-0.025,at=(0,i*0.3-1.05,0.075*(i+1)-0.0125)) for i in range(8)] | color(0.58,0.61,0.64)
tops = [box(2.4,0.3,0.025,at=(0,i*0.3-1.05,0.15*(i+1)-0.0125)) for i in range(8)] | color(0.82,0.83,0.84)
`

// 直接拉伸拱形断面，保留拱下可见的通道。
const arch = `
opening = extrude2d([(-1.5,0),(-1.18,0),(-1.18,2),(-1.14,2.31),(-1.02,2.59),(-0.83,2.83),(-0.59,3.02),(-0.31,3.14),(0,3.18),(0.31,3.14),(0.59,3.02),(0.83,2.83),(1.02,2.59),(1.14,2.31),(1.18,2),(1.18,0),(1.5,0),(1.5,2),(1.45,2.39),(1.30,2.75),(1.06,3.06),(0.75,3.30),(0.39,3.45),(0,3.5),(-0.39,3.45),(-0.75,3.30),(-1.06,3.06),(-1.30,2.75),(-1.45,2.39),(-1.5,2)],-0.25,0.25) | rot(90,0,0) | color(0.8,0.78,0.74)
`

const podium = `
base = box(2,1.4,0.12,at=(0,0,0.06)) | color(0.51,0.56,0.6)
plinth = box(1.68,1.08,0.72,at=(0,0,0.48)) | color(0.76,0.79,0.81)
trim = box(1.74,1.14,0.04,at=(0,0,0.86)) | color(0.39,0.44,0.49)
top = box(1.9,1.3,0.12,at=(0,0,0.94)) | color(0.91,0.91,0.89)
`

// 接待台正面为带格栅的高挡板，背面留出腿部空间和 76 cm 高的工作台面。
const counter = `
kick = box(2.14,0.18,0.1,at=(0,-0.18,0.05)) | color(0.39,0.43,0.47)
apron = box(2.28,0.1,0.94,at=(0,-0.26,0.57)) | color(0.79,0.8,0.78)
foot_l = box(0.1,0.59,0.72,at=(-1.075,0.085,0.36)) | color(0.64,0.65,0.66)
foot_r = box(0.1,0.59,0.72,at=(1.075,0.085,0.36)) | color(0.64,0.65,0.66)
work = box(2.28,0.61,0.04,at=(0,0.095,0.74)) | color(0.86,0.87,0.86)
cap = box(2.4,0.36,0.06,at=(0,-0.22,1.07)) | color(0.91,0.91,0.89)
slats = [box(0.042,0.026,0.94,at=(0.405+i*0.075,-0.323,0.57)) for i in range(10)] | color(0.59,0.61,0.63)
strip = box(1.52,0.02,0.035,at=(-0.38,-0.32,0.91)) | color(0.48,0.55,0.58)
`

// 长椅座面高 45 cm，三条承重横板与两层靠背之间留缝，正面可清楚判断人物坐姿。
const bench = `
feet = [box(0.08,0.56,0.045,at=(i*1.42-0.71,0,0.0225)) for i in range(2)] | color(0.34,0.38,0.42)
legs = [box(0.07,0.14,0.305,at=(i*1.42-0.71,0,0.1975)) for i in range(2)] | color(0.41,0.45,0.48)
supports = [box(0.085,0.56,0.045,at=(i*1.42-0.71,0,0.3725)) for i in range(2)] | color(0.46,0.51,0.54)
brace = box(1.35,0.06,0.065,at=(0,0.04,0.2925)) | color(0.36,0.4,0.43)
seats = [box(1.8,0.16,0.055,at=(0,i*0.18-0.23,0.4225)) for i in range(3)] | color(0.8,0.76,0.68)
posts = [box(0.065,0.06,0.45,at=(i*1.42-0.71,0.28,0.62)) for i in range(2)] | color(0.41,0.45,0.48)
backs = [box(1.8,0.04,0.15,at=(0,0.23,i*0.18+0.615)) for i in range(2)] | color(0.79,0.75,0.68)
`

// 四层陈列架，底座内缩，每层前沿有细挡条，层间错开立板便于识别商品位置。
const shelf = `
foot = box(1.12,0.34,0.09,at=(0,0,0.045)) | color(0.42,0.46,0.48)
cheeks = [box(0.04,0.42,1.76,at=(i*1.16-0.58,0,0.97)) for i in range(2)] | color(0.64,0.67,0.69)
tiers = [box(1.12,0.42,0.04,at=(0,0,i*0.43+0.11)) for i in range(5)] | color(0.82,0.82,0.8)
lips = [box(1.12,0.018,0.025,at=(0,-0.201,i*0.43+0.1425)) for i in range(4)] | color(0.48,0.52,0.56)
rails = [box(1.12,0.025,0.105,at=(0,0.1975,i*0.43+0.1825)) for i in range(4)] | color(0.62,0.67,0.71)
lower = box(0.028,0.36,0.39,at=(-0.22,0,0.325)) | color(0.67,0.71,0.73)
upper = box(0.028,0.36,0.39,at=(0.22,0,1.185)) | color(0.67,0.71,0.73)
`
