package service_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service"
)

type filingGroupReaderFunc func(context.Context, provider.FilingTarget) (provider.FilingGroup, error)

func (read filingGroupReaderFunc) GetAssetGroup(ctx context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
	return read(ctx, target)
}

type filingGroupCatalogStub struct {
	filingGroupReaderFunc
	list func(provider.FilingTarget, string, string) (provider.FilingGroupPage, error)
}

type filingGroupCreatorFunc func(context.Context, provider.FilingTarget) (string, error)

func (create filingGroupCreatorFunc) CreateAssetGroup(ctx context.Context, target provider.FilingTarget) (string, error) {
	return create(ctx, target)
}

func TestAIChannelService_InitializeFilingGroup(t *testing.T) {
	ctx := context.Background()

	t.Run("复用同项目同名 AIGC 组并写回", func(t *testing.T) {
		env := newAchEnv(t)
		channel, err := env.svc.Create(ctx, officialInput())
		if err != nil {
			t.Fatal(err)
		}
		if err := env.svc.SetFilingSecret(ctx, 1, channel.Key, "ak", "sk"); err != nil {
			t.Fatal(err)
		}
		_, err = env.svc.Update(ctx, ChannelUpdateInput{Key: channel.Key, Filing: &model.ChannelFiling{Enabled: true, ProjectName: "studio"}, ActorID: 1})
		if err != nil {
			t.Fatal(err)
		}
		created, listed := 0, 0
		catalog := filingGroupCatalogStub{
			filingGroupReaderFunc: func(_ context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
				if target.GroupID != "group-reused" {
					t.Fatalf("核验应使用已选定的素材组 ID，实际为 %q", target.GroupID)
				}
				return provider.FilingGroup{ID: target.GroupID, Name: "video-canvas-main", Type: "AIGC", Project: "studio"}, nil
			},
			list: func(_ provider.FilingTarget, groupType, _ string) (provider.FilingGroupPage, error) {
				listed++
				if groupType != "AIGC" {
					t.Fatal("初始化应查询 AIGC 组")
				}
				return provider.FilingGroupPage{Items: []provider.FilingGroup{{ID: "group-reused", Name: "video-canvas-main", Type: "AIGC", Project: "studio"}}}, nil
			},
		}
		creator := filingGroupCreatorFunc(func(context.Context, provider.FilingTarget) (string, error) {
			created++
			return "group-created", nil
		})
		env.svc.UseFilingGroups(catalog, creator)
		result, err := env.svc.InitializeFilingGroup(ctx, channel.Key)
		if err != nil || result.Group == nil || result.Group.ID != "group-reused" || result.Created || created != 0 {
			t.Fatalf("初始化结果不符合预期: %+v, %v, created=%d", result, err, created)
		}
		view, err := env.svc.Get(ctx, channel.Key)
		if err != nil || view.Filing.GroupID != "group-reused" || view.Filing.ProjectName != "studio" {
			t.Fatalf("组 ID 未写回: %+v, %v", view, err)
		}
		result, err = env.svc.InitializeFilingGroup(ctx, channel.Key)
		if err != nil || result.Group == nil || result.Group.ID != "group-reused" || result.Created || created != 0 || listed != 1 {
			t.Fatalf("重新初始化应核验已绑定的组: %+v, %v, created=%d, listed=%d", result, err, created, listed)
		}
	})

	t.Run("无候选时创建 AIGC 组并核验后写回", func(t *testing.T) {
		env := newAchEnv(t)
		channel, err := env.svc.Create(ctx, officialInput())
		if err != nil {
			t.Fatal(err)
		}
		if err := env.svc.SetFilingSecret(ctx, 1, channel.Key, "ak", "sk"); err != nil {
			t.Fatal(err)
		}
		_, err = env.svc.Update(ctx, ChannelUpdateInput{Key: channel.Key, Filing: &model.ChannelFiling{Enabled: true}, ActorID: 1})
		if err != nil {
			t.Fatal(err)
		}
		calls := 0
		catalog := filingGroupCatalogStub{
			filingGroupReaderFunc: func(_ context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
				return provider.FilingGroup{ID: target.GroupID, Name: "created", Type: "AIGC", Project: "default"}, nil
			},
			list: func(_ provider.FilingTarget, _ string, _ string) (provider.FilingGroupPage, error) {
				return provider.FilingGroupPage{}, nil
			},
		}
		creator := filingGroupCreatorFunc(func(_ context.Context, target provider.FilingTarget) (string, error) {
			calls++
			if target.ProjectName != "" || target.AccessKey != "ak" || target.SecretKey != "sk" {
				t.Fatal("创建组应使用已保存的项目和密钥")
			}
			return "group-created", nil
		})
		env.svc.UseFilingGroups(catalog, creator)
		result, err := env.svc.InitializeFilingGroup(ctx, channel.Key)
		if err != nil || result.Group == nil || result.Group.ID != "group-created" || !result.Created || calls != 1 {
			t.Fatalf("创建结果不符合预期: %+v, %v, calls=%d", result, err, calls)
		}
	})

	t.Run("创建超时先对账，找到唯一组后不重复创建", func(t *testing.T) {
		env := newAchEnv(t)
		channel, err := env.svc.Create(ctx, officialInput())
		if err != nil {
			t.Fatal(err)
		}
		if err := env.svc.SetFilingSecret(ctx, 1, channel.Key, "ak", "sk"); err != nil {
			t.Fatal(err)
		}
		_, err = env.svc.Update(ctx, ChannelUpdateInput{Key: channel.Key, Filing: &model.ChannelFiling{Enabled: true}, ActorID: 1})
		if err != nil {
			t.Fatal(err)
		}
		listCalls := 0
		catalog := filingGroupCatalogStub{
			filingGroupReaderFunc: func(_ context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
				return provider.FilingGroup{ID: target.GroupID, Name: "video-canvas-main", Type: "AIGC", Project: "default"}, nil
			},
			list: func(_ provider.FilingTarget, _ string, _ string) (provider.FilingGroupPage, error) {
				listCalls++
				if listCalls == 1 {
					return provider.FilingGroupPage{}, nil
				}
				return provider.FilingGroupPage{Items: []provider.FilingGroup{{ID: "group-after-timeout", Name: "video-canvas-main", Type: "AIGC", Project: "default"}}}, nil
			},
		}
		createCalls := 0
		creator := filingGroupCreatorFunc(func(context.Context, provider.FilingTarget) (string, error) {
			createCalls++
			return "", &provider.FilingError{Action: "CreateAssetGroup", Code: "TransportFailure", Uncertain: true}
		})
		env.svc.UseFilingGroups(catalog, creator)
		result, err := env.svc.InitializeFilingGroup(ctx, channel.Key)
		if err != nil || result.Group == nil || result.Group.ID != "group-after-timeout" || createCalls != 1 || listCalls != 2 {
			t.Fatalf("超时对账结果不符合预期: %+v, %v, create=%d list=%d", result, err, createCalls, listCalls)
		}
	})
}

func (stub filingGroupCatalogStub) ListAssetGroups(_ context.Context, target provider.FilingTarget, groupType, token string) (provider.FilingGroupPage, error) {
	return stub.list(target, groupType, token)
}

func TestAIChannelService_ListFilingGroupsDraftOnly(t *testing.T) {
	ctx := context.Background()
	env := newAchEnv(t)
	channel, err := env.svc.Create(ctx, officialInput())
	if err != nil {
		t.Fatal(err)
	}
	if err := env.svc.SetFilingSecret(ctx, 1, channel.Key, "saved-ak", "saved-sk"); err != nil {
		t.Fatal(err)
	}
	audits := len(env.repo.Audits)
	input := FilingGroupListInput{BaseURL: channel.BaseURL, ProjectName: " studio ", GroupType: "LivenessFace", NextToken: "next"}
	for _, credentials := range []struct{ access, secret string }{{"", ""}, {"draft-ak", "draft-sk"}} {
		input.AccessKey, input.SecretKey = credentials.access, credentials.secret
		catalog := filingGroupCatalogStub{list: func(target provider.FilingTarget, groupType, token string) (provider.FilingGroupPage, error) {
			access, secret := credentials.access, credentials.secret
			if access == "" {
				access, secret = "saved-ak", "saved-sk"
			}
			if target.ProjectName != "studio" || target.AccessKey != access || target.SecretKey != secret || groupType != "LivenessFace" || token != "next" {
				t.Fatal("列表应使用当前表单的项目、分页和完整凭证")
			}
			return provider.FilingGroupPage{Items: []provider.FilingGroup{{ID: "group-1"}}, NextToken: "more"}, nil
		}}
		result, err := env.svc.ListFilingGroups(ctx, catalog, channel.Key, input)
		if err != nil || result.NextToken != "more" || len(result.Items) != 1 {
			t.Fatalf("分页结果不符合预期: %v, %v", result, err)
		}
	}
	view, err := env.svc.Get(ctx, channel.Key)
	if err != nil || view.Filing.GroupID != "" || len(env.repo.Audits) != audits {
		t.Fatal("查询不能修改渠道或新增审计")
	}
	input.SecretKey = ""
	_, err = env.svc.ListFilingGroups(ctx, filingGroupCatalogStub{}, channel.Key, input)
	adminWantCode(t, err, errcode.ErrInvalidParams.Code)
}

func TestAIChannelService_ListFilingGroupsPermissionHint(t *testing.T) {
	ctx := context.Background()
	env := newAchEnv(t)
	channel, err := env.svc.Create(ctx, officialInput())
	if err != nil {
		t.Fatal(err)
	}
	catalog := filingGroupCatalogStub{list: func(provider.FilingTarget, string, string) (provider.FilingGroupPage, error) {
		return provider.FilingGroupPage{}, &provider.FilingError{HTTP: http.StatusForbidden, Code: "AccessDenied", RequestID: "ark-request"}
	}}
	result, err := env.svc.ListFilingGroups(ctx, catalog, channel.Key, FilingGroupListInput{
		BaseURL: channel.BaseURL, GroupType: "AIGC", AccessKey: "draft-ak", SecretKey: "draft-sk",
	})
	if err != nil || result.Diagnostic == nil || result.Diagnostic.Code != "AccessDenied" || result.Diagnostic.RequestID != "ark-request" || !strings.Contains(result.Diagnostic.Message, "高级设置") {
		t.Fatalf("查询权限不足时应提示手动配置: %v, %v", result, err)
	}
}

func TestAIChannelService_TestFilingDraftOnly(t *testing.T) {
	ctx := context.Background()
	env := newAchEnv(t)
	channel, err := env.svc.Create(ctx, officialInput())
	if err != nil {
		t.Fatal(err)
	}
	audits := len(env.repo.Audits)
	input := FilingTestInput{BaseURL: channel.BaseURL, GroupID: " group ", ProjectName: " project ", AccessKey: "draft-ak", SecretKey: "draft-sk"}
	reader := filingGroupReaderFunc(func(_ context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
		if target.GroupID != "group" || target.ProjectName != "project" || target.AccessKey != "draft-ak" || target.SecretKey != "draft-sk" {
			t.Fatal("查询应使用表单草稿参数")
		}
		return provider.FilingGroup{ID: target.GroupID, Type: "AIGC", Project: target.ProjectName, RequestID: "group-request"}, nil
	})
	result, err := env.svc.TestFiling(ctx, reader, channel.Key, input)
	if err != nil || result.Group == nil || result.Group.RequestID != "group-request" {
		t.Fatalf("素材组查询未返回诊断信息: %v, %v", result, err)
	}
	view, err := env.svc.Get(ctx, channel.Key)
	if err != nil || view.Filing.GroupID != "" || view.Filing.AccessKeySet || view.Filing.SecretKeySet || len(env.repo.Audits) != audits {
		t.Fatal("测试不能修改渠道、密钥或配置审计")
	}
	input.SecretKey = ""
	if _, err := env.svc.TestFiling(ctx, reader, channel.Key, input); err == nil {
		t.Fatal("应拒绝不完整的草稿密钥")
	}
}

// 本文件测试渠道的虚拟人像库（方舟备案）配置：保存与校验、允许方舟与 BytePlus 同时启用、只写的 AK/SK，
// 以及真人库取备案目标（FilingTarget）时的「配齐才算可用」。

// officialInput 是方舟国内站官方地址的渠道，虚拟人像库只对这类渠道开放。
func officialInput() ChannelCreateInput {
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	return in
}

func filingOn(group string) *model.ChannelFiling {
	return &model.ChannelFiling{Enabled: true, GroupID: group, ProjectName: " zhongzuo "}
}

func TestAIChannelService_UpdateFiling(t *testing.T) {
	ctx := context.Background()

	t.Run("保存：去首尾空白，视图带站点与密钥是否已设置，审计记字段名", func(t *testing.T) {
		e := newAchEnv(t)
		in := createInput()
		in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
		_, _ = e.svc.Create(ctx, in)
		e.repo.Audits = nil
		view, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn(" group-1 "), ActorID: 5})
		if err != nil {
			t.Fatal(err)
		}
		f := view.Filing
		if !f.Enabled || f.GroupID != "group-1" || f.ProjectName != "zhongzuo" || f.Site != "cn-beijing" || f.AccessKeySet || f.SecretKeySet {
			t.Fatalf("视图不符合预期：%+v", f)
		}
		if got := e.repo.AuditActions(); len(got) != 1 || got[0] != model.AuditChannelUpdate {
			t.Fatalf("审计不符合预期：%v", got)
		}
		// 不传 filing 不改
		view, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Name: ptr("改名"), ActorID: 5})
		if !view.Filing.Enabled || view.Filing.GroupID != "group-1" {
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

	t.Run("启用时允许先保存待初始化；关闭时不校验", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, officialInput())
		_, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn("  "), ActorID: 5})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{}, ActorID: 5}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("只有方舟 / BytePlus 官方地址的渠道能启用，关闭不受限", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, createInput()) // gw.example.com 是第三方中转
		_, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn("g"), ActorID: 5})
		adminWantCode(t, err, errcode.ErrChannelInvalid.Code)
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: &model.ChannelFiling{}, ActorID: 5}); err != nil {
			t.Fatalf("关闭虚拟人像库不应被拦：%v", err)
		}
		// 同一次请求里把地址改成官方域名就能启用；反过来启用后改成非官方地址会被拦
		official := "https://ark.ap-southeast.bytepluses.com/api/v3"
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", BaseURL: &official, Filing: filingOn("g"), ActorID: 5}); err != nil {
			t.Fatal(err)
		}
		third := "https://gw.example.com"
		_, err = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", BaseURL: &third, Filing: filingOn("g"), ActorID: 5})
		adminWantCode(t, err, errcode.ErrChannelInvalid.Code)
	})

	t.Run("允许方舟与 BytePlus 同时启用", func(t *testing.T) {
		e := newAchEnv(t)
		_, _ = e.svc.Create(ctx, officialInput())
		other := officialInput()
		other.Key, other.Name = "second", "第二个"
		other.BaseURL = "https://ark.ap-southeast.bytepluses.com/api/v3"
		_, _ = e.svc.Create(ctx, other)
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn("g"), ActorID: 5}); err != nil {
			t.Fatal(err)
		}
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "second", Filing: filingOn("g2"), ActorID: 5}); err != nil {
			t.Fatal(err)
		}
		// 已启用的渠道自己再保存不受影响
		if _, err := e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn("g3"), ActorID: 5}); err != nil {
			t.Fatal(err)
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
	e := newAchEnv(t)
	in := createInput()
	in.BaseURL = "https://ark.cn-beijing.volces.com/api/v3"
	_, _ = e.svc.Create(ctx, in)

	// 没有渠道启用
	if got, err := e.svc.FilingTarget(ctx); err != nil || got != nil {
		t.Fatalf("没有启用时应返回 nil：%+v %v", got, err)
	}
	// 启用了但密钥没配齐也不算可用
	_, _ = e.svc.Update(ctx, ChannelUpdateInput{Key: "main", Filing: filingOn("group-1"), ActorID: 5})
	if got, _ := e.svc.FilingTarget(ctx); got != nil {
		t.Fatalf("密钥没配齐时应返回 nil：%+v", got)
	}
	_ = e.svc.SetFilingSecret(ctx, 6, "main", "AK", "SK")
	got, err := e.svc.FilingTarget(ctx)
	if err != nil || got == nil {
		t.Fatalf("配齐后应返回目标：%+v %v", got, err)
	}
	if got.ChannelKey != "main" || got.GroupID != "group-1" || got.ProjectName != "zhongzuo" ||
		got.AccessKey != "AK" || got.SecretKey != "SK" || got.BaseURL != in.BaseURL {
		t.Fatalf("目标不符合预期：%+v", got)
	}
}
