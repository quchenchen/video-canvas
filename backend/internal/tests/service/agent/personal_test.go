package agent_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service/agent"
)

func personalRun() RunContext {
	rc := platformCtx(960001, "personal")
	rc.CanvasID = 0
	return rc
}

func TestPersonalRun_ReadOnlyWithoutCanvas(t *testing.T) {
	b := newBridgeEnv(t)
	rc := personalRun()
	setup := prepare(t, b, rc, PrepareRequest{Message: "帮我给守塔人定妆"})
	if !strings.Contains(setup.SystemPrompt, "未绑定画布的独立对话") || strings.Contains(setup.FirstMessage, "<画布目录>") || !strings.Contains(setup.FirstMessage, "给守塔人定妆") {
		t.Fatalf("独立对话提示或消息错误 %s", setup.FirstMessage)
	}
	want := []string{"plan_update", "ask_user", "model_list", "skill_search", "skill_read", "show_card"}
	if !slices.Equal(toolNames(setup.Tools), want) || !slices.Contains(setup.DisabledTools, "codemode") {
		t.Fatalf("独立对话意外的工具 %v, %v", toolNames(setup.Tools), setup.DisabledTools)
	}
	for _, tool := range []string{"canvas_get_state", "canvas_apply_ops", "canvas_arrange", "canvas_inspect_image", "admin_list_models", "web_fetch", "drama_read", "task_get"} {
		res := execPlatform(t.Context(), t, b, rc, "direct-"+tool, tool, map[string]any{})
		if !res.IsError || !strings.Contains(res.Content, "独立对话") {
			t.Fatalf("未拦截 %s: %s", tool, res.Content)
		}
	}
	res := execPlatform(t.Context(), t, b, rc, "read", "skill_read", map[string]any{"name": "character-casting-turnaround"})
	if res.IsError || !strings.Contains(res.Content, "运行时能力提示") || !strings.Contains(res.Content, "独立对话未开放这些工具") || !strings.Contains(res.Content, "canvas_apply_ops") {
		t.Fatalf("独立对话中未降级 %+v", res)
	}
}

func TestPersonalRun_RejectsMixedAuthority(t *testing.T) {
	b := newBridgeEnv(t)
	for _, mutate := range []func(*RunContext){

		func(r *RunContext) { r.CollaborationEpoch = 1 },
		func(r *RunContext) { r.Selection = []string{"abc"} },
		func(r *RunContext) { r.CanvasID = 7 },
		func(r *RunContext) { r.Mode = "all" },
		func(r *RunContext) { r.UserID = 0 },
	} {
		rc := personalRun()
		mutate(&rc)
		if _, err := b.br.PrepareRun(t.Context(), rc, PrepareRequest{}); errCode(err) != errcode.ErrInvalidParams.Code {
			t.Fatalf("越权上下文 %+v %v", rc, err)
		}
	}
	rc := personalRun()
	if _, err := b.br.UndoPlatformRun(t.Context(), rc); errCode(err) != errcode.ErrInvalidParams.Code {
		t.Errorf("独立对话不应能撤销画布: %v", err)
	}
	if _, err := b.br.ResolveApproval(t.Context(), rc, model.ApprovalGenerate, json.RawMessage("{}"), model.DecideAgentApprovalReq{}); errCode(err) != errcode.ErrInvalidParams.Code {
		t.Errorf("独立对话不应能批准生成: %v", err)
	}
	if _, err := b.br.ExecuteApproval(t.Context(), rc, model.ApprovalDelete, 1, "x", ApprovalOutcome{Status: model.ApprovalApproved}); errCode(err) != errcode.ErrInvalidParams.Code {
		t.Errorf("独立对话不应能执行删除: %v", err)
	}
}

func TestExplicitSkill_PreloadIsSeparateAndDeduplicated(t *testing.T) {
	b := newBridgeEnv(t)
	msg := "请用 @[角色](skill:character-casting-turnaround) 和 @[角色造型](skill:character-casting-turnaround) 做设定"
	for _, rc := range []RunContext{platformCtx(960003, "all"), personalRun()} {
		setup := prepare(t, b, rc, PrepareRequest{Message: msg})
		content := setup.SkillContext
		if strings.Count(content, "<技能 character-casting-turnaround>") != 1 || !strings.Contains(content, "视觉不变量") || strings.Contains(setup.FirstMessage, "视觉不变量") {
			t.Fatalf("缺少独立、去重的正文或污染历史: %s", content)
		}
	}
	if _, err := b.br.PrepareRun(context.Background(), personalRun(), PrepareRequest{Message: "@[缺失](skill:missing)"}); errCode(err) != errcode.ErrInvalidParams.Code {
		t.Errorf("失效显式技能必须报错: %v", err)
	}
	b.br.SetDisabledTools([]string{"skill_read"})
	if _, err := b.br.PrepareRun(t.Context(), platformCtx(960004, "all"), PrepareRequest{Message: msg}); errCode(err) != errcode.ErrInvalidParams.Code {
		t.Errorf("不能绕过停用: %v", err)
	}
}

func TestPersonalMessage_References(t *testing.T) {
	br, _ := refsBridge(t)
	ctx := t.Context()
	if err := br.CheckPersonalMessage(ctx, 1, "请用 @[角色](skill:character-casting-turnaround) 给 @[画图](model:seedream) 写提示词", nil); err != nil {
		t.Fatal(err)
	}
	for _, msg := range []string{
		"@[剧本](node:n_script)", "@[图片](asset:1)", "@[下架](skill:missing)",
		"@[对话模型](model:claude)", "@[无效](model:missing)",
	} {
		wantAgentCode(t, br.CheckPersonalMessage(ctx, 1, msg, nil), errcode.ErrInvalidParams)
	}
	wantAgentCode(t, br.CheckPersonalMessage(ctx, 0, "你好", nil), errcode.ErrInvalidParams)
	wantAgentCode(t, br.CheckPersonalMessage(ctx, 1, "你好", []string{"n_script"}), errcode.ErrInvalidParams)
}

func TestPersonalRun_BillingAndScriptRestriction(t *testing.T) {
	b := newBridgeEnv(t)
	rc := personalRun()
	rc.BudgetCredits = 5
	setup := prepare(t, b, rc, PrepareRequest{Message: "人物设定"})
	for _, tool := range setup.Tools {
		if tool.Scriptable {
			t.Errorf("独立对话工具不能被脚本调用 %s", tool.Name)
		}
	}
	result := execPlatform(t.Context(), t, b, rc, "codemode/1", "skill_search", map[string]any{"query": "定妆"})
	if !result.IsError {
		t.Fatal("脚本不能间接调独立对话工具")
	}
	if _, _, err := proxyPlatform(t.Context(), b, rc); err != nil {
		t.Fatal(err)
	}
	_, _, err := proxyPlatform(t.Context(), b, rc)
	wantAgentCode(t, err, errcode.ErrAgentOverBudget)
	if len(b.bill.calls) != 1 || b.bill.calls[0].UserID != rc.UserID || b.bill.calls[0].RunID != rc.RunID || b.str.calls != 1 {
		t.Fatal("独立对话没有按用户和运行结算，或预算超限仍然发出请求")
	}
}

func TestExplicitSkill_TooLargeRejectsWholeRequest(t *testing.T) {
	b := newBridgeEnv(t)
	spec := *b.reg.snap.Model.Capabilities.Context
	spec.Window = spec.Output + 100
	b.reg.snap.Model.Capabilities.Context = &spec
	setup, err := b.br.PrepareRun(t.Context(), personalRun(), PrepareRequest{Message: "@[角色](skill:character-casting-turnaround)"})
	wantAgentCode(t, err, errcode.ErrInvalidParams)
	if setup != nil || !strings.Contains(err.Error(), "character-casting-turnaround") {
		t.Fatalf("不能静默截断所选技能 %v", err)
	}
}

func TestExplicitSkill_ResumesPinnedVersionAndRechecksEnabled(t *testing.T) {
	ctx := t.Context()
	se := newSkillEnv(t)
	mustConfirm(t, se, 1, standardPkg(t, "demo", "第一版正文"))
	if _, err := se.svc.SetEnabled(ctx, 1, "demo", true); err != nil {
		t.Fatal(err)
	}
	b := newBridgeEnvWithSkills(t, se.svc)
	rc := personalRun()
	msg := "请用 @[技能](skill:demo)"
	setup := prepare(t, b, rc, PrepareRequest{Message: msg})
	if setup.SkillVersions["demo"] == "" || !strings.Contains(setup.SkillContext, "references/a.md") {
		t.Fatal("缺少固定版本或资源清单")
	}
	mustConfirm(t, se, 1, standardPkg(t, "demo", "第二版正文"))
	if _, err := se.svc.SetActiveVersion(ctx, 1, "demo", 2); err != nil {
		t.Fatal(err)
	}
	req := PrepareRequest{Message: msg, Interjection: true, SkillVersions: setup.SkillVersions}
	for _, env := range []*bridgeEnv{b, newBridgeEnvWithSkills(t, se.svc)} {
		run := prepare(t, env, rc, req)
		if !strings.Contains(run.SkillContext, "第一版正文") || !strings.Contains(run.SkillContext, "demo@v1") || run.FirstMessage != msg || run.SkillVersions["demo"] != setup.SkillVersions["demo"] {
			t.Errorf("插话或重启后切换了技能版本，或重复包装原消息 %s", run.SkillContext)
		}
	}
	otherRC := rc
	otherRC.RunID++
	other := prepare(t, b, otherRC, PrepareRequest{Message: msg})
	if !strings.Contains(other.SkillContext, "第二版正文") {
		t.Error("技能版本不能串到另一轮")
	}
	for _, bad := range []string{"0", "bad", "999999999999"} {
		_, err := newBridgeEnvWithSkills(t, se.svc).br.PrepareRun(ctx, rc, PrepareRequest{Message: msg, Interjection: true, SkillVersions: map[string]string{"demo": bad}})
		wantAgentCode(t, err, errcode.ErrInvalidParams)
	}
	if _, err := se.svc.SetEnabled(ctx, 1, "demo", false); err != nil {
		t.Fatal(err)
	}
	_, err := b.br.PrepareRun(ctx, rc, req)
	wantAgentCode(t, err, errcode.ErrInvalidParams)
}

func TestExplicitSkill_DisabledReadingRefusesBeforeStartingRun(t *testing.T) {
	br, _ := refsBridge(t)
	br.SetDisabledTools([]string{"skill_read"})
	msg := "用 @[导演](skill:director) 提个方案"
	ctx := t.Context()
	wantAgentCode(t, br.CheckPersonalMessage(ctx, 1, msg, nil), errcode.ErrInvalidParams)
	_, err := br.CheckMessage(ctx, 1, 7, msg, nil)
	wantAgentCode(t, err, errcode.ErrInvalidParams)
	if err := br.CheckPersonalMessage(ctx, 1, "普通对话不影响", nil); err != nil {
		t.Fatal(err)
	}
}

// 没有媒体模型时，独立对话仍能给出完整交接提示。用户选定目标后，画布小镜可以先搭结构。
func TestPersonalRun_NoMediaModelsDoesNotBlockCanvasHandoff(t *testing.T) {
	b := newBridgeEnv(t)
	b.reg.models = []provider.ModelInfo{{Key: b.reg.snap.Model.Key, Kind: "agent"}}
	rc := personalRun()
	setup := prepare(t, b, rc, PrepareRequest{Message: "请用 @[总导演](skill:director) 按刚才的方案建画布"})
	if strings.Contains(setup.SystemPrompt, "- cli：") || !strings.Contains(setup.SystemPrompt, "- director：") {
		t.Error("独立对话自动推荐应保留总导演，去掉命令行技能")
	}
	_, note, found := strings.Cut(setup.SkillContext, "<运行时能力提示>")
	if !found || !strings.Contains(note, "canvas_apply_ops") || strings.Count(note, "新建画布并继续") != 1 || !strings.Contains(note, "选择已有画布") {
		t.Errorf("多项工具受限应集中引导一次站内交接：%s", note)
	}
	for _, tool := range setup.Tools {
		if tool.Name == "model_list" && !strings.Contains(tool.Description, "该类媒体") {
			t.Error("模型工具需说明空列表只影响当前媒体类型")
		}
		if tool.Name == "skill_read" && !strings.Contains(tool.Description, "站内") {
			t.Error("技能读取工具需指向站内操作")
		}
	}
	for _, kind := range []string{"image", "video", "audio"} {
		res := execPlatform(t.Context(), t, b, rc, "list-"+kind, "model_list", map[string]any{"kind": kind})
		if res.IsError || res.Content != `{"models":[]}` {
			t.Errorf("%s 没有生成模型应返回空列表: %+v", kind, res)
		}
	}
	tok, _ := b.token(t, "all")
	res := b.tool(t, tok, "canvas_apply_ops", map[string]any{"ops": []map[string]any{
		{"op": "create_node", "kind": "image", "label": "守塔人", "tempId": "hero", "prompt": "灰色雨衣"},
		{"op": "create_node", "kind": "video", "label": "远眺", "tempId": "shot", "prompt": "看向海平面"},
		{"op": "connect", "source": "hero", "target": "shot"},
	}})
	graph := mustParseGraph(t, b.repo)
	if res.IsError || len(graph.Edges) != 1 {
		t.Fatalf("媒体模型为空仍应能建节点、连线: %s", res.Content)
	}
	edge := graph.Edges[0]
	hero, shot := graph.Node(edge.Source()), graph.Node(edge.Target())
	if hero.Kind() != "image" || shot.Kind() != "video" || hero.Data()["model"] != nil || shot.Data()["model"] != nil || paramOpOf(shot) != nil {
		t.Fatalf("未选模型时应保留图片到视频的连线，且不写入模型或生成方式: %s", res.Content)
	}
}

func TestPersonalRun_CLIStillAvailableWhenExplicitlyRequested(t *testing.T) {
	b := newBridgeEnv(t)
	rc := personalRun()
	res := execPlatform(t.Context(), t, b, rc, "search-cli", "skill_search", map[string]any{"query": "cli"})
	if res.IsError || !strings.Contains(res.Content, `"name":"cli"`) {
		t.Fatalf("用户要求命令行帮助时应可找到 CLI：%s", res.Content)
	}
	setup := prepare(t, b, rc, PrepareRequest{Message: "请解释 @[命令行](skill:cli) 的自检命令"})
	if !strings.Contains(setup.SkillContext, "vc doctor") {
		t.Error("显式选择的命令行技能应正常预读")
	}
}
