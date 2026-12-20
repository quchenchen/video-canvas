package canvasdoc_test

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"video-canvas/internal/canvasdoc"
)

func decodeStage3D(t *testing.T, raw string) any {
	t.Helper()
	var value any
	decoder := json.NewDecoder(bytes.NewReader([]byte(raw)))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		t.Fatalf("解码测试舞台失败: %v", err)
	}
	return value
}

func stage3DJSON(override string) string {
	return `{"version":2,"duration":5,"activeCameraId":"c1",` +
		`"actors":[{"id":"a1","label":"角色","color":"#d4d4d8","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"}],` +
		`"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9","keys":[]}],` +
		`"props":[]` + override + `}`
}

// TestStage3DStaticCamera 早期编辑器保存静态机位时省略 keys。只兼容省略，不放行显式坏数据。
func TestStage3DStaticCamera(t *testing.T) {
	base := stage3DJSON(`,"startCameraId":"c1"`)
	replace := func(fields string) string { return strings.Replace(base, `,"keys":[]`, `,"lookAt":"a1"`+fields, 1) }
	key := `{"x":0,"y":2,"z":5,"yaw":0,"pitch":0,"fov":50,"t":0,"ease":"linear"}`
	for _, tc := range []struct {
		name, raw string
		valid     bool
	}{
		{"省略静态轨", replace(""), true},
		{"空轨", replace(`,"keys":[]`), true},
		{"正常轨", replace(`,"keys":[` + key + `]`), true},
		{"显式 null", replace(`,"keys":null`), false},
		{"对象不能代替列表", replace(`,"keys":{}`), false},
		{"缺失关键帧属性", replace(`,"keys":[{"t":0}]`), false},
		{"超过关键帧上限", replace(`,"keys":[` + strings.Repeat(key+",", 2000) + key + `]`), false},
		{"缺目标点", strings.Replace(replace(""), `,"target":[0,1,0]`, "", 1), false},
		{"跟随对象缺失", strings.Replace(replace(""), `"lookAt":"a1"`, `"lookAt":"missing"`, 1), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state := decodeStage3D(t, tc.raw)
			before, _ := json.Marshal(state)
			if got := canvasdoc.ValidStage3D(state); got != tc.valid {
				t.Fatalf("校验结果 %v，预期 %v", got, tc.valid)
			}
			after, _ := json.Marshal(state)
			if !bytes.Equal(before, after) {
				t.Fatal("只读校验改变了原始舞台")
			}
		})
	}
}

func TestValidStage3D(t *testing.T) {
	valid := stage3DJSON(``)
	full := stage3DJSON(`,"presetId":"p1","lightingPreset":"studio","showGrid":true,"startCameraId":"c1","endCameraId":"c1","cameraMoveEasing":"linear","scenePrompt":"雨夜","keyLightAngle":45,"ambientIntensity":0.8,` +
		`"snapshots":[{"id":"s1","cameraId":"c1","label":"快照","assetId":"33","createdAt":"2026-01-01T00:00:00Z"}],` +
		`"thumb":{"assetId":"44"}`)
	customAspect := `{"version":2,"duration":13.5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"cameraMoveEasing":"easeInOut"}`

	tests := []struct {
		name  string
		raw   string
		valid bool
	}{
		{name: "最小合法舞台", raw: valid, valid: true},
		{name: "完整合法字段与引用", raw: full, valid: true},
		{name: "空场景保持为空", raw: customAspect, valid: true},
		{name: "未知版本拒绝", raw: `{"version":3,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "v1 原文需无损升级后再提交", raw: `{"version":1,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "缺少版本拒绝", raw: `{"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "未知顶层字段拒绝", raw: stage3DJSON(`,"extra":"x"`), valid: false},
		{name: "顶层路径字段拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"glbAssetId":"/files/1/a.glb"}`, valid: false},
		{name: "时长超范围拒绝", raw: `{"version":2,"duration":16,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "时长类型错误拒绝", raw: `{"version":2,"duration":"5","activeCameraId":"","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "灯光预设非法拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"lightingPreset":"neon"}`, valid: false},
		{name: "缓动取值非法拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"cameraMoveEasing":"bounce"}`, valid: false},
		{name: "开关类型错误拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"showGrid":"yes"}`, valid: false},
		{name: "背景素材为路径拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[],"backdropAssetId":"https://example.com/a.png"}`, valid: false},
		{name: "活跃机位不存在拒绝", raw: `{"version":2,"duration":5,"activeCameraId":"missing","actors":[],"cameras":[],"props":[]}`, valid: false},
		{name: "终点机位不存在拒绝", raw: stage3DJSON(`,"startCameraId":"c1","endCameraId":"missing"`), valid: false},
		{name: "缩略图带外部地址拒绝", raw: stage3DJSON(`,"thumb":{"assetId":"44","url":"https://example.com/a.jpg"}`), valid: false},
		{name: "缩略图素材编号非数字拒绝", raw: stage3DJSON(`,"thumb":{"assetId":"abc"}`), valid: false},
		{name: "快照机位不存在拒绝", raw: stage3DJSON(`,"snapshots":[{"id":"s1","cameraId":"missing","label":"快照","assetId":"33","createdAt":"2026-01-01T00:00:00Z"}]`), valid: false},
		{name: "快照素材编号非数字拒绝", raw: stage3DJSON(`,"snapshots":[{"id":"s1","cameraId":"c1","label":"快照","assetId":"33.png","createdAt":"2026-01-01T00:00:00Z"}]`), valid: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := canvasdoc.ValidStage3D(decodeStage3D(t, tt.raw)); got != tt.valid {
				t.Fatalf("ValidStage3D = %v，期望 %v", got, tt.valid)
			}
		})
	}
}

func TestValidStage3DCollections(t *testing.T) {
	tests := []struct {
		name  string
		raw   string
		valid bool
	}{
		{
			name: "自定义宽高比与姿态关节",
			raw: `{"version":2,"duration":5,"activeCameraId":"c1","actors":[{"id":"a1","label":"角色","color":"#fff","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"lying","legacyPose":"lying","figureModel":"female","poseJoints":{"headYaw":0.2,"leftArmRaise":1},"keys":[{"x":0,"z":0,"yaw":0,"t":1,"ease":"linear"}]}],` +
				`"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"2.39:1","lookAt":"a1","keys":[{"x":0,"y":2,"z":5,"yaw":0,"pitch":0,"fov":50,"t":1,"ease":"smooth"}]}],"props":[]}`,
			valid: true,
		},
		{
			name:  "数值宽高比与白模道具合法",
			raw:   `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":2.39,"keys":[]}],"props":[{"id":"p1","label":"白模","kind":"glb","glbAssetId":"77","position":[1,0,1],"rotation":[0,0,0],"size":[1,1,1],"color":"#94a3b8"}]}`,
			valid: true,
		},
		{
			name:  "人物超过上限拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[` + repeatStage3DItem(`{"id":"a{ID}","label":"角色","color":"#fff","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"}`, 9) + `],"cameras":[],"props":[]}`,
			valid: false,
		},
		{
			name:  "人物重复 ID 拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[{"id":"a1","label":"角色","color":"#fff","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"},{"id":"a1","label":"角色","color":"#fff","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"}],"cameras":[],"props":[]}`,
			valid: false,
		},
		{
			name:  "人物缺少位置拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[{"id":"a1","label":"角色","color":"#fff","rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"}],"cameras":[],"props":[]}`,
			valid: false,
		},
		{
			name:  "人物位置含非数值拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[{"id":"a1","label":"角色","color":"#fff","position":[0,"x",0],"rotationY":0,"height":1.7,"posePreset":"idle","figureModel":"male"}],"cameras":[],"props":[]}`,
			valid: false,
		},
		{
			name:  "人物姿势不在列表拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[{"id":"a1","label":"角色","color":"#fff","position":[0,0,0],"rotationY":0,"height":1.7,"posePreset":"dance","figureModel":"male"}],"cameras":[],"props":[]}`,
			valid: false,
		},
		{
			name:  "机位看向不存在的人物拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9","lookAt":"missing","keys":[]}],"props":[]}`,
			valid: false,
		},
		{
			name:  "机位视野超范围拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":200,"aspectRatio":"16:9","keys":[]}],"props":[]}`,
			valid: false,
		},
		{
			name:  "机位宽高比超范围拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"50:1","keys":[]}],"props":[]}`,
			valid: false,
		},
		{
			name:  "道具种类未知拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[{"id":"p1","label":"道具","kind":"rocket","position":[0,0,0],"rotation":[0,0,0],"size":[1,1,1],"color":"#fff"}]}`,
			valid: false,
		},
		{
			name:  "道具尺寸非正拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[{"id":"p1","label":"道具","kind":"box","position":[0,0,0],"rotation":[0,0,0],"size":[1,0,1],"color":"#fff"}]}`,
			valid: false,
		},
		{
			name:  "快照超过上限拒绝",
			raw:   `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9","keys":[]}],"props":[],"snapshots":[` + repeatStage3DItem(`{"id":"s{ID}","cameraId":"c1","label":"快照","assetId":"33","createdAt":"2026-01-01T00:00:00Z"}`, 25) + `]}`,
			valid: false,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := canvasdoc.ValidStage3D(decodeStage3D(t, tt.raw)); got != tt.valid {
				t.Fatalf("ValidStage3D = %v，期望 %v", got, tt.valid)
			}
		})
	}
}

func repeatStage3DItem(item string, count int) string {
	items := make([]string, count)
	for index := range items {
		items[index] = strings.ReplaceAll(item, "{ID}", strconv.Itoa(index+1))
	}
	return strings.Join(items, ",")
}
