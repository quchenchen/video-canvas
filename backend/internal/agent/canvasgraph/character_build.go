package canvasgraph

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// characterBuildSlotMax 是单个槽位的条目 id / 素材 id 长度上限，对齐前端约束。
const characterBuildSlotMax = 64

// slotKeys 是三个参考槽位的中文名，用于报错和提示词。
var slotKeys = []struct {
	key  string
	name string
}{
	{"portrait", "人像"},
	{"costume", "服装"},
	{"pose", "姿势"},
}

// validateSlot 校验单个槽位。
//
// 来源只有两种，且**来源与「有没有真实参考图」是两件事**：
//   - gallery：内置库条目，必须给 id；若该条目已被转存成用户素材，可以再带 assetId，
//     这时它既能在提示词里指代内置条目，也能进参考图编号（选内置图就是这条路径）。
//   - upload：用户自传，必须给 assetId，不给 id。
func validateSlot(field string, s *CharacterBuildSlot) error {
	if s == nil {
		return nil
	}
	switch s.Source {
	case "gallery":
		if s.ID == "" {
			return errors.New("内置库槽位要写 id")
		}
	case "upload":
		if s.AssetID == "" {
			return errors.New("上传槽位要写 assetId")
		}
		if s.ID != "" {
			return errors.New("上传槽位不能带内置库 id")
		}
	default:
		return errors.New("槽位 source 只能是 gallery 或 upload")
	}
	return nil
}

// newCharacterBuild 按 Agent 给的三槽位配方构造 data.characterBuild；全部为空时返回 nil（捏合节点可以先建空配方，再逐槽更新）。
func newCharacterBuild(op *CharacterBuildOp) (map[string]any, error) {
	if op == nil {
		return nil, nil
	}
	meta := map[string]any{"portrait": nil, "costume": nil, "pose": nil, "stylePreset": ""}
	for _, s := range slotKeys {
		var slot *CharacterBuildSlot
		switch s.key {
		case "portrait":
			slot = op.Portrait
		case "costume":
			slot = op.Costume
		case "pose":
			slot = op.Pose
		}
		if slot == nil {
			continue
		}
		if err := validateSlot(s.name, slot); err != nil {
			return nil, err
		}
		meta[s.key] = map[string]any{"source": slot.Source, "id": slot.ID, "assetId": slot.AssetID}
	}
	if op.StylePreset != nil {
		if len([]rune(*op.StylePreset)) > characterBuildSlotMax {
			return nil, errors.New("画风 key 过长")
		}
		meta["stylePreset"] = *op.StylePreset
	}
	return meta, nil
}

// patchCharacterBuild 只改给了的槽位，其余原样保留；不校验画风 key 是否存在（未知 key 在生成时回退到无预设）。
func patchCharacterBuild(n Node, op *CharacterBuildOp) error {
	meta, _ := n.Data()["characterBuild"].(map[string]any)
	if meta == nil {
		meta = map[string]any{"portrait": nil, "costume": nil, "pose": nil, "stylePreset": ""}
		n.Data()["characterBuild"] = meta
	}
	for _, s := range slotKeys {
		var slot *CharacterBuildSlot
		switch s.key {
		case "portrait":
			slot = op.Portrait
		case "costume":
			slot = op.Costume
		case "pose":
			slot = op.Pose
		}
		if slot == nil {
			continue
		}
		if err := validateSlot(s.name, slot); err != nil {
			return err
		}
		meta[s.key] = map[string]any{"source": slot.Source, "id": slot.ID, "assetId": slot.AssetID}
	}
	if op.StylePreset != nil {
		meta["stylePreset"] = *op.StylePreset
	}
	return nil
}

// buildMeta 从节点 data.characterBuild 里取一个槽位，转成内部结构；缺失返回 nil。
func buildMeta(meta map[string]any, key string) *CharacterBuildSlot {
	raw, _ := meta[key].(map[string]any)
	if raw == nil {
		return nil
	}
	return &CharacterBuildSlot{Source: str(raw["source"]), ID: str(raw["id"]), AssetID: str(raw["assetId"])}
}

// buildStyle 取节点画风 key。
func buildStyle(meta map[string]any) string {
	return strings.TrimSpace(str(meta["stylePreset"]))
}

// stylePresets 是人物捏合的画风预设，与原站 STYLE_PRESETS 一致；key 对应 data.characterBuild.stylePreset。
var stylePresets = map[string]string{
	"":              "",
	"realistic":     "写实商业摄影级质感，85mm 人像镜头，自然柔和光影，真实肌肤纹理与织物细节，8k 高清画质。",
	"fashion":       "日韩时尚穿搭杂志画报风格，干净极简摄影棚背景，高级色调，突出人物颜值与服装剪裁。",
	"film":          "35mm 富士胶片摄影质感，轻微胶片颗粒，柔和复古暖调，自然街拍光影与电影呼吸感。",
	"semi_real":     "2.5D 半写实高精度游戏角色原画，唯美厚涂光影，精致五官与华丽布料金属质感。",
	"anime":         "日系精致二次元插画风格，细腻赛璐璐与厚涂光影过渡，动漫角色立绘质感，色彩通透干净。",
	"cel_anime":     "动画电影级画面质感，清澈高饱和光影，细腻体积光与发丝高光，干净唯美的动漫色彩。",
	"manga":         "日本黑白漫画原稿风格，利落精准的G笔线稿，细腻漫画网点纸阴影与层次对比。",
	"render3d":      "Unreal Engine 5 / Octane Render 次世代 3D 角色渲染，细腻次表面散射肌肤材质，电影级布光。",
	"chibi_box":     "高品质 PVC 涂装完成品手办质感，柔和摄影棚柔光箱布光，精致材质高光与微距景深。",
	"cyberpunk":     "赛博朋克科幻视觉风格，雨夜霓虹冷暖双色轮廓光，未来感材质反光与电影级氛围。",
	"concept_sheet": "标准角色设定集全身立绘，纯白干净无杂物背景，均匀漫反射布光，清晰展示全身服装结构与配饰细节。",
}

// composeCharacterBuildPrompt 按三槽位配方组装语义提示词，语义与原站 buildRecipePrompt 一致：
// 「图1人像 + 图2服装 + 图3姿势 + 风格」，用自然语言逐项描述。槽位缺失时自动跳过并重排编号。
// 编号只数「有真实参考图」的槽位（AssetID 非空）：上传槽位一定有，内置库槽位在图片被转存后也有；
// 只有内置库 id、没转存的槽位没图进通道，退回纯文字描述。
func composeCharacterBuildPrompt(meta map[string]any) string {
	portrait := buildMeta(meta, "portrait")
	costume := buildMeta(meta, "costume")
	pose := buildMeta(meta, "pose")
	styleKey := buildStyle(meta)

	// 有 assetId 的槽位才进编号通道；只有内置库 id 的槽位无图，只描述
	imgIdx := 0
	nextImg := func() int { imgIdx++; return imgIdx }

	var clauses []string
	if portrait != nil {
		if portrait.AssetID != "" {
			clauses = append(clauses, fmt.Sprintf("• 人物：图%d中的人物，保持其脸型、五官、发型和发色一致。人物的肤色必须与图1人物一致，所有裸露皮肤必须与脸部肤色统一。", nextImg()))
		} else {
			clauses = append(clauses, "• 人物：以选中的内置人像参考为人物基准，保持其脸型、五官、发型和发色一致。")
		}
	}
	if costume != nil {
		if costume.AssetID != "" {
			clauses = append(clauses, fmt.Sprintf("• 服装：让人物穿上图%d中展示的整套服装和配饰，每件单品的颜色、款式、面料与配饰都以图%d为准。", nextImg(), imgIdx))
		} else {
			clauses = append(clauses, "• 服装：让人物穿上选中的内置服装参考（整套服装和配饰）。")
		}
	}
	if pose != nil {
		if pose.AssetID != "" {
			clauses = append(clauses, fmt.Sprintf("• 姿势：按照图%d中人体模型的动作和镜头角度摆姿势；仅参考姿势与构图，不复制图中人物的外观与服装。", nextImg()))
		} else {
			clauses = append(clauses, "• 姿势：按照选中的内置姿势参考（人体模型的动作和镜头角度）摆姿势。")
		}
	}
	if len(clauses) == 0 {
		return "请先选择人像/服装/姿势参考图。"
	}

	lines := []string{
		fmt.Sprintf("请根据提供的 %d 张参考图，生成一张完整的人物图像：", imgIdx),
	}
	lines = append(lines, clauses...)
	if style, ok := stylePresets[styleKey]; ok && style != "" {
		lines = append(lines, "• 风格："+style+" 人物比例协调，手部与五官自然，光影统一。")
	}
	lines = append(lines, "画面中没有任何文字、标志或水印。")
	return strings.Join(lines, "\n")
}

// mergeCharacterBuildSlots 把三槽位里有 assetId 的素材合并进 src.Params["images"]，
// 让它们走手动参考通道被编号成「图片1/图片2/图片3」，与提示词里的图 N 指代一致。
// 上传槽位天然有 assetId；内置库槽位在选图时被转存成用户素材后也有（见 gallery.Materialize），
// 所以这里只认 assetId，不再看 source——来源与「有没有参考图」是两件事。
func (s *GenSource) mergeCharacterBuildSlots(meta map[string]any) {
	var ids []string
	for _, slot := range slotKeys {
		m := buildMeta(meta, slot.key)
		if m == nil || m.AssetID == "" {
			continue
		}
		ids = append(ids, m.AssetID)
	}
	if len(ids) == 0 {
		return
	}
	// 保留 params.images 里已有的手动参考，再把槽位素材追加进去（去重）
	existing := s.Params["images"]
	list := make([]any, 0, len(ids)+2)
	switch v := existing.(type) {
	case []any:
		list = append(list, v...)
	}
	seen := map[string]bool{}
	for _, item := range list {
		if num, ok := item.(string); ok {
			seen[num] = true
		} else if num, ok := item.(json.Number); ok {
			seen[num.String()] = true
		}
	}
	for _, id := range ids {
		if !seen[id] {
			list = append(list, id)
			seen[id] = true
		}
	}
	s.Params["images"] = list
}
