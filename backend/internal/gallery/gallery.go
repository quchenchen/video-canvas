// Package gallery 提供人物捏合三库（人像 / 服装 / 姿势）的只读参考索引。
//
// 数据是随二进制走的内置快照 data/{portrait,costume,pose}.json，由 scripts/gen-gallery-index.mjs
// 从 ai-pose-gallery-zh 生成：运行时不联网、不落库、不进 model.All()、不加迁移
// （见 docs/design/人物捏合/参考图浏览台.md §6.3，与 provider/modelmeta 的 embed 快照同一路数）。
//
// 索引一次性全量下发给前端，由前端做内存筛选。这是刻意的取舍：标签依赖当前二级分类动态生成、
// 搜索要求瞬时响应，两件事放服务端都要每次点击发一次请求，做不到参照产品的交互
// （同文档 §4）。
package gallery

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
)

//go:embed data/*.json
var dataFS embed.FS

// ErrUnknownSlot 表示请求了不存在的库。
var ErrUnknownSlot = errors.New("没有这个参考库")

// ErrUnknownItem 表示在库里找不到这条素材。
var ErrUnknownItem = errors.New("没有这条参考素材")

// slotFiles 是槽位名 → 索引文件的对应，顺序即前端装填条的默认顺序（人像 → 服装 → 姿势）。
var slotFiles = []struct{ Slot, File string }{
	{"portrait", "data/portrait.json"},
	{"costume", "data/costume.json"},
	{"pose", "data/pose.json"},
}

// Item 是一条参考素材。字段名为了省体积用短名，与 scripts/gen-gallery-index.mjs 及前端约定一致：
// id 原始 id、n 展示名、c1/c2 一级二级分类、t 缩略图、alt 副名（日文名 / 发型名）、
// src 来源、nsfw 敏感、hot 推荐位（人像）、angle 角度（姿势）、group 分组键（姿势）。
type Item struct {
	ID    string   `json:"id"`
	Name  string   `json:"n"`
	Cat1  string   `json:"c1,omitempty"`
	Cat2  string   `json:"c2,omitempty"`
	Tags  []string `json:"tags,omitempty"`
	Thumb string   `json:"t"`
	// Full 是原图地址：选进槽位转成生成参考图时用它。缩略图只有 4–15 KB，拿去生成会糊。
	Full  string `json:"o,omitempty"`
	Alt   string `json:"alt,omitempty"`
	Src   string `json:"src,omitempty"`
	Nsfw  bool   `json:"nsfw,omitempty"`
	Hot   bool   `json:"hot,omitempty"`
	Angle string `json:"angle,omitempty"`
	Group string `json:"group,omitempty"`
}

// Slot 是一个库的全量索引。
type Slot struct {
	Slot  string `json:"slot"`
	Total int    `json:"total"`
	// Revision 是索引内容 sha256 的前 12 位；索引换了它才换，前端据此缓存，不必带版本号。
	Revision string `json:"revision"`
	Items    []Item `json:"items"`
}

var (
	once  sync.Once
	cache map[string]Slot
	// loadErr 记录解析失败；正常构建出来的二进制不会走到这里，走到就是数据文件坏了。
	loadErr error
)

func load() {
	cache = make(map[string]Slot, len(slotFiles))
	for _, entry := range slotFiles {
		raw, err := dataFS.ReadFile(entry.File)
		if err != nil {
			loadErr = fmt.Errorf("读取内置索引 %s 失败: %w", entry.File, err)
			return
		}
		var items []Item
		if err := json.Unmarshal(raw, &items); err != nil {
			loadErr = fmt.Errorf("解析内置索引 %s 失败: %w", entry.File, err)
			return
		}
		sum := sha256.Sum256(raw)
		cache[entry.Slot] = Slot{
			Slot:     entry.Slot,
			Total:    len(items),
			Revision: hex.EncodeToString(sum[:])[:12],
			Items:    items,
		}
	}
}

// Get 返回某个库的全量索引。
// Items 共享缓存里的底层切片，调用方只读，不要就地修改。
// @param slot 槽位名：portrait / costume / pose
// @returns 索引；slot 不认识时返回 ErrUnknownSlot，内置数据损坏时返回解析错误
func Get(slot string) (Slot, error) {
	once.Do(load)
	if loadErr != nil {
		return Slot{}, loadErr
	}
	v, ok := cache[slot]
	if !ok {
		return Slot{}, ErrUnknownSlot
	}
	return v, nil
}

// Slots 返回支持的全部槽位名，顺序与装填条一致。
func Slots() []string {
	out := make([]string, 0, len(slotFiles))
	for _, entry := range slotFiles {
		out = append(out, entry.Slot)
	}
	return out
}

// Find 在某个库里按 id 找一条素材。
// 索引进内存后按 id 升序排列，但一次只有 3 千条，线性查足够（materialize 是低频操作）。
// @param slot 槽位名
// @param id 素材 id
// @returns 素材；库不存在返回 ErrUnknownSlot，id 不在库里返回 ErrUnknownItem
func Find(slot, id string) (Item, error) {
	v, err := Get(slot)
	if err != nil {
		return Item{}, err
	}
	for _, item := range v.Items {
		if item.ID == id {
			return item, nil
		}
	}
	return Item{}, ErrUnknownItem
}

// cdnBase 是本地缩略图与原图的公开前缀。
// 默认 /gallery/，即把参照仓库的 thumbs、img 挂在 web 的 /gallery/ 下与前端同源；
// 换对象存储时设 GALLERY_CDN_BASE=https://img.example.com/gallery/，改这一处即可。
func cdnBase() string {
	if v := strings.TrimSpace(os.Getenv("GALLERY_CDN_BASE")); v != "" {
		return v
	}
	return "/gallery/"
}

// isHTTP 判断是不是可直接下载的绝对地址。
func isHTTP(path string) bool {
	return strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://")
}

// SourceURL 把条目里的路径解析成后端可下载的绝对地址。
// 第三方 CDN 外链（服装 1,760 张）原样返回；相对路径要拼 CDN 基址，
// 基址本身不是绝对地址时报错——后端没法相对自己下载。
// @param path 条目里的缩略图或原图路径
// @returns 绝对地址
func SourceURL(path string) (string, error) {
	if path == "" {
		return "", errors.New("这条素材没有可下载的图")
	}
	if isHTTP(path) {
		return path, nil
	}
	base := cdnBase()
	if !isHTTP(base) {
		return "", fmt.Errorf("GALLERY_CDN_BASE 必须是绝对地址才能转存，当前 %q", base)
	}
	return strings.TrimRight(base, "/") + "/" + strings.TrimLeft(path, "/"), nil
}
