package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service"
)

// 本文件测试渠道的虚拟人像库（方舟 / BytePlus 备案）配置：保存与校验、多个渠道可同时启用、只写的 AK/SK，
// 以及取备案目标（FilingTarget / FilingTargets）时的「配齐才算可用」与素材组自动创建。

// officialInput 是方舟国内站官方地址的渠道，虚拟人像库只对这类渠道开放。
func officialInput() ChannelCreateInput {
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	return in
}

// filingOn 是启用虚拟人像库的配置：只有开关与项目名。
// GroupId 由方舟 CreateAssetGroup 自动产生并写回，不由配置提供，所以这里没有它。
func filingOn() *model.ChannelFiling {
	return &model.ChannelFiling{Enabled: true, ProjectName: " zhongzuo "}
}

// fakeGroupCreator 返回预设的素材组 ID，并记录被调用的次数。
type fakeGroupCreator struct {
	id    string
	calls int
	err   error
}

func (f *fakeGroupCreator) CreateAssetGroup(context.Context, provider.FilingTarget) (string, error) {
	f.calls++
	if f.err != nil {
		return "", f.err
	}
	return f.id, nil
}

// newFilingEnv 是带素材组创建器的渠道服务环境。
func newFilingEnv(t *testing.T, creator FilingGroupCreator) *achEnv {
	t.Helper()
	e := newAchEnv(t)
	e.svc = NewAIChannelService(e.repo, e.cfg, e.cfg, e.lister, e.repo, e.notifier, creator)
	return e
}

// seedGroup 直接写库预置一个已生成的 GroupId，模拟自动建组之后的状态。
func seedGroup(t *testing.T, e *achEnv, key, group string) {
	t.Helper()
	ch, err := e.repo.GetChannel(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(model.ChannelFiling{Enabled: true, GroupID: group, ProjectName: "zhongzuo"})
	if err != nil {
		t.Fatal(err)
	}
	ch.FilingJSON = model.JSONText(raw)
	if err := e.repo.UpdateChannel(context.Background(), ch); err != nil {
		t.Fatal(err)
	}
}

func TestAIChannelService_UpdateFiling(t *testing.T) {
	ctx := context.Background()

	t.Run("保存：去首尾空白，GroupId 留空等接口生成，视图带站点与密钥是否已设置", func(t *testing.T) {
		e := newAchEnv(t)
		in := createInput()
		in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
		_, _ = e.svc.Create(ctx, in)
		e.repo.Audits = nil
		view, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
		if err != nil {
			t.Fatal(err)
		}
		f := view.Filing
		if !f.Enabled || f.GroupID != "" || f.ProjectName != "zhongzuo" || f.Site != "cn-beijing" || f.AccessKeySet || f.SecretKeySet {
			t.Fatalf("视图不符合预期：%+v", f)
		}
		if got := e.repo.AuditActions(); len(got) != 1 || got[0] != model.AuditChannelUpdate {
			t.Fatalf("审计不符合预期：%v", got)
		}
		// 不传 filing 不改
		view, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Name: ptr("改名"), ActorID: 5})
		if !view.Filing.Enabled || view.Filing.ProjectName != "zhongzuo" {
			t.Fatalf("不传 filing 时配置应保留：%+v", view.Filing)
		}
	})

	t.Run("BytePlus 渠道识别为国际站", func(t *testing.T) {
		e := newAchEnv(t)
		in := createInput()
		in.BaseURL = "https://ark.ap-southeast.bytepluses.com/api/v3"
		_, _ = e.svc.Create(ctx, in)
		view, _ := e.svc.Get(ctx, "main")
		if view.Filing.Site != "ap-southeast-1" || view.Filing.Enabled {
			t.Fatalf("视图不符合预期：%+v", view.Filing)
		}
	})

	t.Run("启用不再要求素材组 ID；关闭时不校验", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, officialInput())
		// GroupId 由 CreateAssetGroup 产生，保存配置时不应再拦“没填素材组 ID”
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5}); err != nil {
			t.Fatalf("启用虚拟人像库不应再要求手填素材组 ID：%v", err)
		}
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{}, ActorID: 5}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("已生成的 GroupId 在保存时保留；项目名变化时清空重建", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, officialInput())
		seedGroup(t, e, "main", "group-generated")
		// 同一个项目名再保存：沿用已生成的 GroupId
		view, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{Enabled: true, ProjectName: "zhongzuo"}, ActorID: 5})
		if err != nil {
			t.Fatal(err)
		}
		if view.Filing.GroupID != "group-generated" {
			t.Fatalf("同项目名应保留 GroupId：%+v", view.Filing)
		}
		// 项目名变了：旧组属于旧项目，清空让下次按新项目重建，保证三处项目一致
		view, err = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{Enabled: true, ProjectName: "other"}, ActorID: 5})
		if err != nil {
			t.Fatal(err)
		}
		if view.Filing.GroupID != "" {
			t.Fatalf("项目名变化应清空 GroupId：%+v", view.Filing)
		}
	})

	t.Run("只有方舟 / BytePlus 官方地址的渠道能启用，关闭不受限", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, createInput()) // gw.example.com 是第三方中转
		_, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
		adminWantCode(t, err, errcode.ErrChannelInvalid.Code)
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{}, ActorID: 5}); err != nil {
			t.Fatalf("关闭虚拟人像库不应被拦：%v", err)
		}
		// 同一次请求里把地址改成官方域名就能启用；反过来启用后改成非官方地址会被拦
		official := "https://ark.ap-southeast.bytepluses.com/api/v3"
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", BaseURL: &official, Filing: filingOn(), ActorID: 5}); err != nil {
			t.Fatal(err)
		}
		third := "https://gw.example.com"
		_, err = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", BaseURL: &third, Filing: filingOn(), ActorID: 5})
		adminWantCode(t, err, errcode.ErrChannelInvalid.Code)
	})

	t.Run("方舟与 BytePlus 可以同时启用，互不顶掉", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, officialInput())
		other := officialInput()
		other.Key, other.Name = "second", "第二个"
		_, _ = e.svc.Create(ctx, other)
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5}); err != nil {
			t.Fatal(err)
		}
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "second", Filing: filingOn(), ActorID: 5}); err != nil {
			t.Fatalf("第二个渠道也应能启用：%v", err)
		}
		// 各自保留自己的配置
		view, _ := e.svc.Get(ctx, "main")
		if !view.Filing.Enabled {
			t.Fatalf("先启用的渠道不应被关掉：%+v", view.Filing)
		}
	})
}

func TestAIChannelService_SetFilingSecret(t *testing.T) {
	ctx := context.Background()

	t.Run("两项都存入 ai_secrets，视图显示已设置，审计不含值", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, createInput())
		e.repo.Audits = nil
		if err := e.svc.SetFilingSecret(ctx, 6, "main", " AK1 ", " SK1 "); err != nil {
			t.Fatal(err)
		}
		if v, _ := e.cfg.Get(ctx, model.ChannelFilingAccessKeyName("main")); v != "AK1" {
			t.Fatalf("Access Key 应能读回：%q", v)
		}
		if v, _ := e.cfg.Get(ctx, model.ChannelFilingSecretKeyName("main")); v != "SK1" {
			t.Fatalf("Secret Key 应能读回：%q", v)
		}
		if got := e.repo.AuditActions(); len(got) != 1 || got[0] != model.AuditChannelFilingSecret || len(e.repo.Audits[0].DetailJSON) != 0 {
			t.Fatalf("审计不符合预期：%v", got)
		}
		view, _ := e.svc.Get(ctx, "main")
		if !view.Filing.AccessKeySet || !view.Filing.SecretKeySet || view.SecretSet {
			t.Fatalf("视图不符合预期：%+v", view)
		}
	})

	t.Run("缺一项 400，渠道不存在 404", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, createInput())
		adminWantCode(t, e.svc.SetFilingSecret(ctx, 6, "main", "AK", "  "), errcode.ErrInvalidParams.Code)
		adminWantCode(t, e.svc.SetFilingSecret(ctx, 6, "nope", "AK", "SK"), errcode.ErrChannelNotFound.Code)
	})

	t.Run("删除渠道连带删掉虚拟人像库的密钥", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, createInput())
		_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK", "SK")
		if err := e.svc.Delete(ctx, 6, "main"); err != nil {
			t.Fatal(err)
		}
		if _, ok := e.repo.Secrets[model.ChannelFilingAccessKeyName("main")]; ok {
			t.Fatal("Access Key 应已删除")
		}
		if _, ok := e.repo.Secrets[model.ChannelFilingSecretKeyName("main")]; ok {
			t.Fatal("Secret Key 应已删除")
		}
	})
}

func TestAIChannelService_FilingTarget(t *testing.T) {
	ctx := context.Background()
	creator := &fakeGroupCreator{id: "group-auto-1"}
	e := newFilingEnv(t, creator)
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	_, _ = e.svc.Create(ctx, in)

	// 没有渠道启用
	if got, err := e.svc.FilingTarget(ctx, "main"); err != nil || got != nil {
		t.Fatalf("没有启用时应返回 nil：%+v %v", got, err)
	}
	// 启用了但密钥没配齐也不算可用
	_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
	if got, _ := e.svc.FilingTarget(ctx, "main"); got != nil {
		t.Fatalf("密钥没配齐时应返回 nil：%+v", got)
	}
	_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK", "SK")
	// 配齐但素材组还没建：自动调 CreateAssetGroup，并用它生成的 GroupId
	got, err := e.svc.FilingTarget(ctx, "main")
	if err != nil || got == nil {
		t.Fatalf("配齐后应返回目标：%+v %v", got, err)
	}
	if got.ChannelKey != "main" || got.GroupID != "group-auto-1" || got.ProjectName != "zhongzuo" ||
		got.AccessKey != "AK" || got.SecretKey != "SK" || got.BaseURL != in.BaseURL {
		t.Fatalf("目标不符合预期：%+v", got)
	}
	if creator.calls != 1 {
		t.Fatalf("首次应调用一次 CreateAssetGroup，实际 %d", creator.calls)
	}
	// 再取一次：GroupId 已写回渠道配置，不再重复建组
	again, err := e.svc.FilingTarget(ctx, "main")
	if err != nil || again == nil || again.GroupID != "group-auto-1" {
		t.Fatalf("二次取目标不符合预期：%+v %v", again, err)
	}
	if creator.calls != 1 {
		t.Fatalf("GroupId 已存在时不应重复建组，实际调用 %d 次", creator.calls)
	}
}

func TestAIChannelService_FilingTarget_KeepsExistingGroup(t *testing.T) {
	ctx := context.Background()
	creator := &fakeGroupCreator{id: "should-not-be-used"}
	e := newFilingEnv(t, creator)
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	_, _ = e.svc.Create(ctx, in)
	seedGroup(t, e, "main", "group-existing")
	_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK", "SK")
	got, err := e.svc.FilingTarget(ctx, "main")
	if err != nil || got == nil || got.GroupID != "group-existing" {
		t.Fatalf("已有 GroupId 应直接复用：%+v %v", got, err)
	}
	if creator.calls != 0 {
		t.Fatalf("已有 GroupId 时不应建组，实际调用 %d 次", creator.calls)
	}
}

func TestAIChannelService_FilingTarget_GroupCreateFails(t *testing.T) {
	ctx := context.Background()
	e := newFilingEnv(t, &fakeGroupCreator{err: errcode.ErrFilingUpstream})
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	_, _ = e.svc.Create(ctx, in)
	_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
	_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK", "SK")
	if _, err := e.svc.FilingTarget(ctx, "main"); err == nil {
		t.Fatal("建组失败应向上返回错误")
	}
}

// 两个站点同时启用时：各自的素材组、凭证、站点互不干扰，模型切到哪边就用哪边的备案。
func TestAIChannelService_FilingTargets(t *testing.T) {
	ctx := context.Background()
	creator := &fakeGroupCreator{id: "group-auto"}
	e := newFilingEnv(t, creator)
	_, _ = e.svc.Create(ctx, officialInput())
	bp := officialInput()
	bp.Key, bp.Name = "bp", "BytePlus"
	bp.BaseURL = "https://ark.ap-southeast.bytepluses.com/api/v3"
	_, _ = e.svc.Create(ctx, bp)

	// 都没启用：空
	if got, err := e.svc.FilingTargets(ctx); err != nil || len(got) != 0 {
		t.Fatalf("没有启用时应返回空：%+v %v", got, err)
	}
	_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
	_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "bp", Filing: filingOn(), ActorID: 5})
	// 只配了开关没配凭证：列表里没有它们
	if channels, _ := e.svc.FilingChannels(ctx); len(channels) != 0 {
		t.Fatalf("凭证没配齐时不应出现在可备案渠道里：%+v", channels)
	}
	if targets, _ := e.svc.FilingTargets(ctx); len(targets) != 0 {
		t.Fatalf("凭证没配齐时不应有目标：%+v", targets)
	}

	_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK1", "SK1")
	_ = e.svc.SetFilingSecret(ctx, 6, "bp", "AK2", "SK2")
	targets, err := e.svc.FilingTargets(ctx)
	if err != nil || len(targets) != 2 {
		t.Fatalf("应返回两个目标：%+v %v", targets, err)
	}
	byKey := map[string]provider.FilingTarget{}
	for _, tg := range targets {
		byKey[tg.ChannelKey] = tg
	}
	if byKey["main"].AccessKey != "AK1" || byKey["bp"].AccessKey != "AK2" || byKey["bp"].BaseURL != bp.BaseURL {
		t.Fatalf("目标不符合预期：%+v", byKey)
	}

	channels, err := e.svc.FilingChannels(ctx)
	if err != nil || len(channels) != 2 {
		t.Fatalf("channels = %+v, %v", channels, err)
	}
	labels := map[string]string{}
	for _, c := range channels {
		labels[c.Key] = c.SiteLabel
	}
	if labels["main"] != "方舟" || labels["bp"] != "BytePlus" {
		t.Fatalf("站点标签 = %v", labels)
	}

	// 按渠道取目标；没见过 / 已删除的渠道返回 nil
	if got, _ := e.svc.FilingTarget(ctx, "bp"); got == nil || got.SecretKey != "SK2" {
		t.Fatalf("按渠道取目标 = %+v", got)
	}
	if got, _ := e.svc.FilingTarget(ctx, "nope"); got != nil {
		t.Fatalf("不存在的渠道应返回 nil：%+v", got)
	}
}

// 素材组创建失败不能被当成未知错误：上游 403 一路冒到 handler 会变成 500「服务内部错误」，
// 用户拿着这句话什么也做不了。鉴权类要给 409 + 缺什么权限，其他给 502 + 原文。
func TestAIChannelService_FilingGroupUpstreamError(t *testing.T) {
	ctx := context.Background()

	setup := func(t *testing.T, creator FilingGroupCreator) *achEnv {
		t.Helper()
		e := newFilingEnv(t, creator)
		_, _ = e.svc.Create(ctx, officialInput())
		_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(), ActorID: 5})
		_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK1", "SK1")
		return e
	}

	t.Run("AccessDenied 给 409 并说清缺什么权限", func(t *testing.T) {
		e := setup(t, &fakeGroupCreator{err: errors.New(
			"方舟 CreateAssetGroup 返回错误 AccessDenied: User is not authorized to perform: ark:CreateAssetGroup on resource: trn:iam::3002331416:project/default")})
		targets, err := e.svc.FilingTargets(ctx)
		if targets != nil {
			t.Fatalf("失败时不应返回目标：%+v", targets)
		}
		adminWantCode(t, err, errcode.ErrFilingDenied.Code)
		msg := err.Error()
		for _, want := range []string{"IAM", "ark:CreateAssetGroup"} {
			if !strings.Contains(msg, want) {
				t.Fatalf("提示里应包含 %q，实际 %q", want, msg)
			}
		}
	})

	t.Run("其他失败给 502 并保留原文", func(t *testing.T) {
		e := setup(t, &fakeGroupCreator{err: errors.New("方舟 CreateAssetGroup 返回 HTTP 502")})
		_, err := e.svc.FilingTargets(ctx)
		adminWantCode(t, err, errcode.ErrFilingUpstream.Code)
		if !strings.Contains(err.Error(), "HTTP 502") {
			t.Fatalf("应保留上游原文：%v", err)
		}
	})
}
