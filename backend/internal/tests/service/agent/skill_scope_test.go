package agent_test

import (
	"context"
	"strings"
	"testing"

	"video-canvas/internal/model"
	. "video-canvas/internal/service/agent"
)

// 使用场景：画布 Agent（enabled）与短剧四环节（drama_steps）各自独立，短剧不再要求先启用。
func TestSkillService_DramaStepsIndependentOfEnabled(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	mustConfirm(t, e, 1, standardPkg(t, "demo", "正文"))
	if _, err := e.svc.SetDramaSteps(ctx, 1, "demo", []string{"assets"}); err != nil {
		t.Fatal(err)
	}
	items, err := e.svc.DramaSkills(ctx, "assets")
	if err != nil || len(items) != 1 {
		t.Fatalf("只开短剧环节、未开画布 Agent 也应出现在短剧下拉: %+v %v", items, err)
	}
	if _, err := e.svc.DramaSkill(ctx, "demo", "assets"); err != nil {
		t.Fatalf("只开短剧环节应可读取: %v", err)
	}
	enabled, err := e.svc.Enabled(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range enabled {
		if b.Name == "demo" {
			t.Fatal("没开画布 Agent 不应进 Agent 目录")
		}
	}
}

func TestSkillService_DramaStepsNeedActiveVersion(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	if _, _, err := e.repo.ReserveVersionForTest("draft"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.SetDramaSteps(ctx, 1, "draft", []string{"video"}); codeOf(err) != 61009 {
		t.Fatalf("没有生效版本时新增环节应返回 61009: %v", err)
	}
	if _, err := e.svc.SetDramaSteps(ctx, 1, "draft", []string{}); err != nil {
		t.Fatalf("清空环节不需要生效版本: %v", err)
	}
}

func TestSkillService_DeleteNeedsAllScopesOff(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	mustConfirm(t, e, 1, standardPkg(t, "demo", "正文"))
	if _, err := e.svc.SetDramaSteps(ctx, 1, "demo", []string{"video"}); err != nil {
		t.Fatal(err)
	}
	check, err := e.svc.DeleteCheck(ctx, "demo")
	if err != nil || check.CanDelete || check.Reason == "" {
		t.Fatalf("开着短剧环节时不能删除: %+v %v", check, err)
	}
	if err := e.svc.DeleteSkill(ctx, 1, "demo"); codeOf(err) != 61010 {
		t.Fatalf("应返回 61010: %v", err)
	}
	if _, err := e.svc.SetDramaSteps(ctx, 1, "demo", nil); err != nil {
		t.Fatal(err)
	}
	if check, _ := e.svc.DeleteCheck(ctx, "demo"); !check.CanDelete {
		t.Fatalf("全部场景关闭后应可删除: %+v", check)
	}
	if err := e.svc.DeleteSkill(ctx, 1, "demo"); err != nil {
		t.Fatal(err)
	}
}

func TestSkillService_ListScopeFilter(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	mustConfirm(t, e, 1, standardPkg(t, "agent-only", "正文"))
	mustConfirm(t, e, 1, standardPkg(t, "drama-only", "正文"))
	mustConfirm(t, e, 1, standardPkg(t, "idle", "正文"))
	if _, err := e.svc.SetEnabled(ctx, 1, "agent-only", true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.SetDramaSteps(ctx, 1, "drama-only", []string{"plan"}); err != nil {
		t.Fatal(err)
	}
	names := func(status string) map[string]bool {
		t.Helper()
		page, err := e.svc.List(ctx, &model.ListSkillReq{Status: status})
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]bool{}
		for _, it := range page.List {
			if it.Source == "imported" {
				out[it.Name] = it.InUse
			}
		}
		return out
	}
	if got := names("agent"); len(got) != 1 || !got["agent-only"] {
		t.Errorf("agent: %v", got)
	}
	if got := names("drama"); len(got) != 1 || !got["drama-only"] {
		t.Errorf("drama: %v", got)
	}
	if got := names("unused"); len(got) != 1 || got["idle"] {
		t.Errorf("unused 应只有 idle 且 in_use=false: %v", got)
	}
	// 旧取值兼容一个版本：enabled 同 agent、disabled 同 unused
	if got := names("enabled"); len(got) != 1 || !got["agent-only"] {
		t.Errorf("enabled: %v", got)
	}
	if got := names("disabled"); len(got) != 1 || got["idle"] {
		t.Errorf("disabled: %v", got)
	}
	page, _ := e.svc.List(ctx, &model.ListSkillReq{Status: "unused"})
	for _, it := range page.List {
		if it.Source == "builtin" {
			t.Fatal("内置技能不算未使用")
		}
	}
}

func TestSkillService_ConfirmImportWithScope(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	t.Run("新技能按确认时选的场景生效", func(t *testing.T) {
		v := mustImport(t, e, 1, standardPkg(t, "demo", "第一版"))
		it, err := e.svc.ConfirmImport(ctx, 1, v.ID, SkillScope{Enabled: true, DramaSteps: []string{"video", "assets"}})
		if err != nil {
			t.Fatal(err)
		}
		if !it.Enabled || len(it.DramaSteps) != 2 || !it.InUse {
			t.Fatalf("%+v", it)
		}
		if items, _ := e.svc.DramaSkills(ctx, "video"); len(items) != 1 {
			t.Fatalf("导入后应立即出现在短剧下拉: %+v", items)
		}
	})
	t.Run("新版本忽略场景，沿用技能现有设置", func(t *testing.T) {
		v := mustImport(t, e, 1, standardPkg(t, "demo", "第二版"))
		it, err := e.svc.ConfirmImport(ctx, 1, v.ID, SkillScope{Enabled: false, DramaSteps: []string{"plan"}})
		if err != nil {
			t.Fatal(err)
		}
		if !it.Enabled || len(it.DramaSteps) != 2 {
			t.Fatalf("新版本不应改动场景: %+v", it)
		}
	})
	t.Run("非法环节 10001，且不入库", func(t *testing.T) {
		v := mustImport(t, e, 1, standardPkg(t, "other", "正文"))
		if _, err := e.svc.ConfirmImport(ctx, 1, v.ID, SkillScope{DramaSteps: []string{"bad"}}); codeOf(err) != 10001 {
			t.Fatalf("%v", err)
		}
		if _, err := e.svc.Get(ctx, "other"); codeOf(err) != 61004 {
			t.Fatalf("非法请求不应建技能: %v", err)
		}
	})
}

func TestSkillService_CatalogTags(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()

	all, err := e.svc.Enabled(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var director *SkillBrief
	for i := range all {
		if all[i].Name == "director" {
			director = &all[i]
			break
		}
	}
	if director == nil || !strings.Contains(strings.Join(director.Tags, ","), "画布提效") {
		t.Fatalf("内置技能应带标签: %+v", director)
	}

	raw := "---\nname: tagged\ndescription: 带标签的技能\ntags: [短剧, 反转]\n---\n正文\n"
	v := mustImport(t, e, 1, zipOf(t, map[string]string{"SKILL.md": raw}))
	if _, err := e.svc.ConfirmImport(ctx, 1, v.ID, SkillScope{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	all, err = e.svc.Enabled(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range all {
		if b.Name == "tagged" {
			if got := strings.Join(b.Tags, ","); got != "短剧,反转" {
				t.Fatalf("导入技能的标签 = %q", got)
			}
			return
		}
	}
	t.Fatal("导入技能应出现在目录")
}

// 导入技能的标签在广场目录和小镜搜索里应是同一份，停用后也应一起消失。
func TestSkillService_SearchImportedTags(t *testing.T) {
	for _, tc := range []struct {
		name, tags string
	}{
		{"标签数组", "[冷开场, ' 断点剪接 ', 冷开场, 42, '']"},
		{"中英文逗号", "'冷开场， 断点剪接, 冷开场 , '"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newSkillEnv(t)
			ctx := context.Background()
			raw := "---\nname: tagged\ndescription: 导入的剪辑方法\ntags: " + tc.tags + "\n---\n正文\n"
			v := mustImport(t, e, 1, zipOf(t, map[string]string{"SKILL.md": raw}))
			if _, err := e.svc.ConfirmImport(ctx, 1, v.ID, SkillScope{Enabled: true}); err != nil {
				t.Fatal(err)
			}
			hits, err := e.svc.Search(ctx, "断点剪接")
			if err != nil || len(hits) != 1 || hits[0].Name != "tagged" || strings.Join(hits[0].Tags, ",") != "冷开场,断点剪接" {
				t.Fatalf("应按导入标签精确定位技能，标签保序去重：%+v, err=%v", hits, err)
			}
			hits[0].Tags[1] = "污染"
			if again, err := e.svc.Search(ctx, "断点剪接"); err != nil || len(again) != 1 || again[0].Name != "tagged" {
				t.Fatalf("搜索返回的标签不应污染目录：%+v, err=%v", again, err)
			}
			if _, err := e.svc.SetEnabled(ctx, 1, "tagged", false); err != nil {
				t.Fatal(err)
			}
			if hits, err := e.svc.Search(ctx, "断点剪接"); err != nil || len(hits) != 0 {
				t.Fatalf("停用后仍能按标签搜到：%+v, err=%v", hits, err)
			}
		})
	}
}

// 首次加载与命中缓存返回的每一层切片都应独立。
func TestSkillService_CatalogTagsAreIsolated(t *testing.T) {
	e := newSkillEnv(t)
	ctx := context.Background()
	for i := range 3 {
		all, err := e.svc.Enabled(ctx)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, item := range all {
			if item.Name != "director" {
				continue
			}
			found = true
			if len(item.Tags) == 0 || item.Tags[0] == "污染" {
				t.Fatalf("第 %d 次读取，目录标签已丢失或被污染", i+1)
			}
			item.Tags[0] = "污染"
		}
		if !found {
			t.Fatal("缺少内置导演技能")
		}
	}
}
