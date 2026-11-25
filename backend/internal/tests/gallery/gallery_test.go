package gallery_test

import (
	"errors"
	"testing"

	"video-canvas/internal/gallery"
)

// 三库都必须能读出来，且 total 与 items 一致——索引生成脚本改坏时先在这里炸。
func TestGetSlots(t *testing.T) {
	want := map[string]int{
		"portrait": 1499,
		"costume":  3224,
		"pose":     1439,
	}
	for slot, wantTotal := range want {
		v, err := gallery.Get(slot)
		if err != nil {
			t.Fatalf("%s: %v", slot, err)
		}
		if v.Total != wantTotal {
			t.Errorf("%s: total = %d, 期望 %d", slot, v.Total, wantTotal)
		}
		if len(v.Items) != v.Total {
			t.Errorf("%s: len(items) = %d, total = %d", slot, len(v.Items), v.Total)
		}
		if len(v.Revision) != 12 {
			t.Errorf("%s: revision = %q, 期望 12 位", slot, v.Revision)
		}
	}
}

// 每条素材的必备字段不能空：前端拿不到 id 就填不回槽位，拿不到缩略图就是一片空白。
func TestItemsComplete(t *testing.T) {
	for _, slot := range gallery.Slots() {
		v, err := gallery.Get(slot)
		if err != nil {
			t.Fatalf("%s: %v", slot, err)
		}
		for _, item := range v.Items {
			if item.ID == "" {
				t.Fatalf("%s: 有素材缺 id", slot)
			}
			if item.Name == "" {
				t.Errorf("%s/%s: 缺展示名", slot, item.ID)
			}
			if item.Thumb == "" {
				t.Errorf("%s/%s: 缺缩略图", slot, item.ID)
			}
		}
	}
}

// 服装的一级分类必须是二选一：基础库没有这个字段，生成脚本按「现实」兜底，漏兜底会多出空值。
func TestCostumeCat1(t *testing.T) {
	v, err := gallery.Get("costume")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]int{}
	for _, item := range v.Items {
		seen[item.Cat1]++
	}
	for _, cat := range []string{"现实", "二次元"} {
		if seen[cat] == 0 {
			t.Errorf("一级分类缺少 %q", cat)
		}
	}
	if len(seen) != 2 {
		t.Errorf("一级分类应只有 现实 / 二次元，实际 %v", seen)
	}
}

// 姿势每条都要有分组键：分组视图靠它把同一姿势的多个角度聚成一组。
func TestPoseGroup(t *testing.T) {
	v, err := gallery.Get("pose")
	if err != nil {
		t.Fatal(err)
	}
	groups := map[string]int{}
	for _, item := range v.Items {
		if item.Group == "" {
			t.Fatalf("%s: 缺分组键", item.ID)
		}
		if item.Angle == "" {
			t.Errorf("%s: 缺角度", item.ID)
		}
		groups[item.Group]++
	}
	// 分组键是「体系|编号」：同一个编号在 full_sexy 与 full_single 下是两套不同姿势，
	// 只有纯编号会得到 80，按体系拆开后实测 288 组（1439 条 ÷ 288 ≈ 每组 5 个角度）
	if len(groups) != 288 {
		t.Errorf("分组数 = %d, 期望 288", len(groups))
	}
}

// 人像的推荐位（热门 或 精选）实测 12 条，是前端「推荐」横排的数据来源。
func TestPortraitHot(t *testing.T) {
	v, err := gallery.Get("portrait")
	if err != nil {
		t.Fatal(err)
	}
	hot := 0
	for _, item := range v.Items {
		if item.Hot {
			hot++
		}
	}
	if hot != 12 {
		t.Errorf("推荐位 = %d 条, 期望 12", hot)
	}
}

func TestUnknownSlot(t *testing.T) {
	if _, err := gallery.Get("dress"); !errors.Is(err, gallery.ErrUnknownSlot) {
		t.Fatalf("未知槽位应返回 ErrUnknownSlot，实际 %v", err)
	}
}
