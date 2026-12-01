package agent_test

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"

	. "video-canvas/internal/service/agent"
)

func TestAdminHarnessCanAskAndPreview(t *testing.T) {
	for _, name := range []string{"ask_user", "admin_preview_test_run"} {
		if !slices.Contains(AgentToolsForMode("admin"), name) {
			t.Errorf("后台应能调用 %s", name)
		}
	}
	if slices.Contains(AgentToolsForMode("all"), "admin_preview_test_run") {
		t.Error("画布不应拿到后台试跑预检")
	}
	_, bridge, rc := phaseTwoEnv()
	p, err := bridge.ProposeApproval(context.Background(), rc, "ask", json.RawMessage(`{"question":"要接入哪个工作流？","kind":"text"}`))
	if err != nil || p == nil || p.IsError || !p.Terminate {
		t.Fatalf("后台应能发出提问卡：%+v %v", p, err)
	}
}

type trialPreflightFake struct {
	*adminFake
	input map[string]any
	err   error
}

func (f *trialPreflightFake) GetOwnedByStorageKey(_ context.Context, userID uint64, key string) (*model.Asset, error) {
	if userID != 42 || key != "g1/demo.png" {
		return nil, repository.ErrNotFound
	}
	return &model.Asset{ID: 9007199254740993, UserID: userID, Kind: "image"}, nil
}

func (f *trialPreflightFake) DryRun(_ context.Context, _ uint64, _ string, input map[string]any) (any, error) {
	f.input = input
	return nil, f.err
}

func (f *trialPreflightFake) ClaimAdminAttempt(context.Context, uint64, string, string, string) (int, error) {
	return 1, nil
}

func TestAdminTrialPreflight(t *testing.T) {
	for _, tc := range []struct {
		name   string
		images string
		userID uint64
		dryErr error
		want   string
	}{
		{name: "网页链接与原有 ID 混用", images: `["https://canvas.example/files/g1/demo.png",57]`, userID: 42},
		{name: "本地路径", images: `["/files/g1/demo.png",57]`, userID: 42},
		{name: "禁止他人素材", images: `["/files/g1/demo.png"]`, userID: 43, want: "找不到可用的图片"},
		{name: "外部地址", images: `["https://outside.example/image.png"]`, userID: 42, want: "平台素材链接"},
		{name: "拒绝附件预览链接", images: `["/files/g1/demo.png?v=thumb"]`, userID: 42, want: "平台素材链接"},
		{name: "插件拒绝输入", images: `[56]`, userID: 42, dryErr: errcode.ErrConfigInvalid.WithMsg("插件仅支持全能参考"), want: "插件仅支持全能参考"},
		{name: "内部错误脱敏", images: `[56]`, userID: 42, dryErr: errors.New("private error"), want: "配置处理失败"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake := &trialPreflightFake{adminFake: newAdminFake(), err: tc.dryErr}
			fake.bodies["a"] = json.RawMessage(`{"key":"a","kind":"video","label":"测试模型","channels":[{"channel":"main","upstream_model":"test","protocol":{"plugin":"test","version":"1.0.0"}}],"capabilities":{"ops":["omni"],"prompt":{"max_length":2000},"refs":{"image":{"on":true,"max":3,"max_mb":30}}},"pricing":{"billing":"per_call","unit":2}}`)
			bridge := NewAgentBridge(BridgeDeps{Admin: NewAdminAssistantService(AdminAssistantDeps{
				Models: fake, Users: fake, TrialAssets: fake, TrialPreview: fake, Attempts: fake,
			}), DramaApprovalKey: []byte("trial-preflight-test")})
			rc := RunContext{RunID: 1, UserID: tc.userID, SessionID: 1, Mode: "admin"}
			args := json.RawMessage(`{"model_key":"a","input":{"prompt":"测试","op":"omni","images":` + tc.images + `},"reason":"验证接入"}`)
			preview, err := bridge.ExecutePlatformTool(context.Background(), rc, "preview", "admin_preview_test_run", args)
			if err != nil || preview == nil {
				t.Fatalf("预检调用失败：%+v %v", preview, err)
			}
			if tc.want != "" {
				if !preview.IsError || !strings.Contains(preview.Content, tc.want) || strings.Contains(preview.Content, "private error") {
					t.Fatalf("预检应直接返回安全的失败原因：%+v", preview)
				}
				return
			}
			if preview.IsError || !strings.Contains(preview.Content, "未请求上游") || fake.input == nil {
				t.Fatalf("应执行离线预检：%+v", preview)
			}
			p, err := bridge.ProposeApproval(context.Background(), rc, "admin_test_run", args)
			if err != nil || p == nil || p.IsError || !strings.Contains(string(p.Payload), `"images":["9007199254740993","57"]`) {
				t.Fatalf("应使用规范化素材生成审批：%+v %v", p, err)
			}
			var wire map[string]any
			if err := json.Unmarshal(p.Payload, &wire); err != nil {
				t.Fatal(err)
			}
			payload, err := json.Marshal(wire)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := bridge.ResolveApproval(context.Background(), rc, "admin_test_run", payload, model.DecideAgentApprovalReq{Decision: "approve"}); err != nil {
				t.Fatalf("经过 JSON 往返后应保留大整数素材 ID 和审批签名：%v", err)
			}
		})
	}
}
