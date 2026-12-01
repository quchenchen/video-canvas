package service

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

// 这一份只管「后台写进来的字段怎么校验、怎么规整」：中英文名、中英文描述、分类、预览地址，
// 以及题材不能带哪些字段。业务顺序（锁、审计、缓存失效）留在 admin_drama_preset.go。

// dramaPresetKeyPattern 是 key 的合法字符集：小写字母、数字、下划线。
// 不放上限进去，长度由 maxDramaPresetNameRunes 之外的字段长度单独判（这里 32 是库里的列宽）。
var dramaPresetKeyPattern = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)

// dramaPresetCategories 是画风分类的取值，与前端分类页签、内置画风一致；空串表示未分类。
var dramaPresetCategories = []string{"", "live", "3d", "2d", "art"}

// presetFields 是校验、规整后的预设字段。
type presetFields struct {
	kind       string
	key        string
	name       string
	nameEN     string
	prompt     string
	promptEN   string
	category   string
	previewURL string
	enabled    bool
}

// presetStyleExtras 是画风专有的四个字段的原始值；题材一律不许带。
type presetStyleExtras struct {
	prompt   *string
	promptEN *string
	category *string
	preview  *string
}

// normalizeDramaPreset 校验并规整新建请求：key 合法且不撞保留值，名称 1–64 字，
// 画风的描述 ≤500 字、英文描述 ≤1000 字、分类只能是 live / 3d / 2d / art，
// 预览地址 ≤1024 字且必须是站内绝对路径或 http(s)；题材不允许带描述、分类与预览图。
func normalizeDramaPreset(req *model.SaveDramaPresetReq) (*presetFields, error) {
	kind, key, err := normalizePresetIdentity(req.Kind, req.Key)
	if err != nil {
		return nil, err
	}
	name, err := normalizePresetName(req.Name)
	if err != nil {
		return nil, err
	}
	nameEN, err := normalizePresetNameEN(req.NameEN)
	if err != nil {
		return nil, err
	}

	f := &presetFields{kind: kind, key: key, name: name, nameEN: nameEN, enabled: req.Enabled == nil || *req.Enabled}
	extras := presetStyleExtras{prompt: req.Prompt, promptEN: req.PromptEN, category: req.Category, preview: req.Preview}
	if kind == model.DramaPresetKindGenre {
		// 题材只有 key + 中英文名：描述、分类与预览图传了也按参数错误拒绝，而不是悄悄丢掉
		return f, rejectGenreExtras(extras)
	}
	return f, f.fillStyleExtras(extras)
}

// normalizePresetIdentity 校验种类与 key：key 写进 drama_projects，没有外键兜底，格式必须严。
func normalizePresetIdentity(kind, rawKey string) (string, string, error) {
	if err := checkPresetKind(kind); err != nil {
		return "", "", err
	}
	key := strings.TrimSpace(rawKey)
	if !dramaPresetKeyPattern.MatchString(key) {
		return "", "", errcode.ErrDramaPresetInvalid.WithMsg("key 只能用小写字母、数字和下划线，最长 32 位")
	}
	if key == dramaPresetReservedKey {
		return "", "", errcode.ErrDramaPresetInvalid.WithMsg("custom 是自定义画风的保留值，不能用作 key")
	}
	return kind, key, nil
}

// fillStyleExtras 把画风的描述、英文描述、分类与预览地址规整后写进字段。
func (f *presetFields) fillStyleExtras(x presetStyleExtras) error {
	var err error
	if f.prompt, err = normalizePresetPrompt(x.prompt); err != nil {
		return err
	}
	if f.promptEN, err = normalizePresetPromptEN(x.promptEN); err != nil {
		return err
	}
	if f.category, err = normalizePresetCategory(x.category); err != nil {
		return err
	}
	if x.preview != nil {
		f.previewURL, err = normalizePreviewURL(*x.preview)
	}
	return err
}

// rejectGenreExtras 拒绝题材带画风专有字段。
func rejectGenreExtras(x presetStyleExtras) error {
	switch {
	case nonEmptyPresetValue(x.prompt), nonEmptyPresetValue(x.promptEN):
		return errcode.ErrDramaPresetInvalid.WithMsg("题材不需要画风描述")
	case nonEmptyPresetValue(x.category):
		return errcode.ErrDramaPresetInvalid.WithMsg("题材没有分类")
	case nonEmptyPresetValue(x.preview):
		return errcode.ErrDramaPresetInvalid.WithMsg("题材没有预览图")
	}
	return nil
}

// nonEmptyPresetValue 判断可选字符串是否带了内容；没传和空串都算没带。
func nonEmptyPresetValue(raw *string) bool { return raw != nil && strings.TrimSpace(*raw) != "" }

// presetUpdateFields 把修改请求变成「列名 → 新值」，并按条目种类校验：题材不许带描述、分类与预览图。
func presetUpdateFields(row *model.DramaPreset, req *model.UpdateDramaPresetReq) (map[string]any, error) {
	fields := map[string]any{}
	if err := putPresetNames(fields, req); err != nil {
		return nil, err
	}
	extras := presetStyleExtras{prompt: req.Prompt, promptEN: req.PromptEN, category: req.Category, preview: req.Preview}
	if row.Kind == model.DramaPresetKindGenre {
		return fields, rejectGenreExtras(extras)
	}
	return fields, putStyleExtras(fields, row, extras)
}

// putPresetNames 写入改动过的中英文名；英文名允许清空，表示英文项目退回中文名。
func putPresetNames(fields map[string]any, req *model.UpdateDramaPresetReq) error {
	if req.Name != nil {
		name, err := normalizePresetName(*req.Name)
		if err != nil {
			return err
		}
		fields["name"] = name
	}
	if req.NameEN != nil {
		nameEN, err := normalizePresetNameEN(req.NameEN)
		if err != nil {
			return err
		}
		fields["name_en"] = nameEN
	}
	return nil
}

// putStyleExtras 写入画风专有字段：只写请求里出现的，预览地址变了要顺手清掉平台存储定位。
func putStyleExtras(fields map[string]any, row *model.DramaPreset, x presetStyleExtras) error {
	prompt, err := normalizePresetPrompt(x.prompt)
	if err != nil {
		return err
	}
	promptEN, err := normalizePresetPromptEN(x.promptEN)
	if err != nil {
		return err
	}
	category, err := normalizePresetCategory(x.category)
	if err != nil {
		return err
	}
	if x.prompt != nil {
		fields["prompt"] = prompt
	}
	if x.promptEN != nil {
		fields["prompt_en"] = promptEN
	}
	if x.category != nil {
		fields["category"] = category
	}
	if x.preview == nil {
		return nil
	}
	url, err := normalizePreviewURL(*x.preview)
	if err != nil {
		return err
	}
	fields["preview_url"] = url
	// 手填地址意味着这条不再指向平台存储里的图，定位列必须一起清掉，
	// 否则预览路由还会按旧 key 返回上一张图
	if url != row.PreviewURL {
		fields["preview_key"] = ""
		fields["preview_storage_id"] = uint64(0)
	}
	return nil
}

// normalizePresetName 去掉首尾空白后按字符数（不是字节数）限长，中文与英文一样长。
func normalizePresetName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if n := utf8.RuneCountInString(name); n < 1 || n > maxDramaPresetNameRunes {
		return "", errcode.ErrDramaPresetInvalid.WithMsg(fmt.Sprintf("名称需要 1–%d 个字", maxDramaPresetNameRunes))
	}
	return name, nil
}

// normalizePresetNameEN 规整英文名称：可以留空（成片语言为 en 时退回中文名），非空按列宽限长。
func normalizePresetNameEN(raw *string) (string, error) {
	if raw == nil {
		return "", nil
	}
	name := strings.TrimSpace(*raw)
	if utf8.RuneCountInString(name) > maxDramaPresetNameENRunes {
		return "", errcode.ErrDramaPresetInvalid.WithMsg(fmt.Sprintf("英文名称最多 %d 个字符", maxDramaPresetNameENRunes))
	}
	return name, nil
}

// normalizePresetPrompt 规整画风的中文描述（可留空）。
func normalizePresetPrompt(raw *string) (string, error) {
	if raw == nil {
		return "", nil
	}
	prompt := strings.TrimSpace(*raw)
	if utf8.RuneCountInString(prompt) > maxDramaPresetPromptRunes {
		return "", errcode.ErrDramaPresetInvalid.WithMsg(fmt.Sprintf("画风描述最多 %d 个字", maxDramaPresetPromptRunes))
	}
	return prompt, nil
}

// normalizePresetPromptEN 规整画风的英文描述：同一段意思英文更长，上限单独放宽到 1000。
func normalizePresetPromptEN(raw *string) (string, error) {
	if raw == nil {
		return "", nil
	}
	prompt := strings.TrimSpace(*raw)
	if utf8.RuneCountInString(prompt) > maxDramaPresetPromptENRunes {
		return "", errcode.ErrDramaPresetInvalid.WithMsg(fmt.Sprintf("英文画风描述最多 %d 个字符", maxDramaPresetPromptENRunes))
	}
	return prompt, nil
}

// normalizePresetCategory 规整画风分类：只认 live / 3d / 2d / art，空串表示未分类。
func normalizePresetCategory(raw *string) (string, error) {
	if raw == nil {
		return "", nil
	}
	category := strings.TrimSpace(*raw)
	if !slices.Contains(dramaPresetCategories, category) {
		return "", errcode.ErrDramaPresetInvalid.WithMsg("分类只能是 live / 3d / 2d / art，或者留空")
	}
	return category, nil
}

// normalizePreviewURL 只接受空串、站内绝对路径（/ 开头）或 http(s) 地址。
// 拒绝 javascript: 、data: 之类的伪协议：这个值会直接进 <img src>。
func normalizePreviewURL(raw string) (string, error) {
	url := strings.TrimSpace(raw)
	if url == "" {
		return "", nil
	}
	if utf8.RuneCountInString(url) > maxDramaPresetPreviewURL {
		return "", errcode.ErrDramaPresetInvalid.WithMsg("预览图地址过长")
	}
	if strings.HasPrefix(url, "/") && !strings.HasPrefix(url, "//") {
		return url, nil
	}
	if strings.HasPrefix(url, "https://") || strings.HasPrefix(url, "http://") {
		return url, nil
	}
	return "", errcode.ErrDramaPresetInvalid.WithMsg("预览图地址必须是站内路径或 http(s) 地址")
}
