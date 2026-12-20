package agent

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

// readSkillBody 与 skill_read 共用同一套启用校验、版本固定、文件清单和运行时能力提示。
// restored 来自 Agent 服务的运行记录，平台重启后也不能把已选版本静默换成新版。
func (b *AgentBridge) readSkillBody(ctx context.Context, sess *bridgeSession, name string, restored uint64) (*SkillContent, string, error) {
	pinned := b.pinnedSkill(sess, name)
	if pinned != 0 && restored != 0 && pinned != restored {
		return nil, "", skillVersionError(name)
	}
	if pinned == 0 {
		pinned = restored
	}
	c, err := b.skillLib().ReadSkill(ctx, name, pinned)
	if err != nil {
		return nil, "", err
	}
	if (pinned != 0 && pinned != c.VersionID) || !b.pinSkill(sess, c) {
		return nil, "", skillVersionError(name)
	}
	content := skillBodyText(c)
	if note := b.skillCapabilityNote(ctx, sess, c.Body); note != "" {
		content += "\n\n" + note
	}
	return c, content, nil
}

func skillVersionError(name string) error {
	return errcode.ErrInvalidParams.WithMsg(fmt.Sprintf("技能「%s」的原版本已失效，请重新选择", truncateRunes(name, 80)))
}

// explicitSkill 只接受运行记录里与本条引用同名的版本号，不能由用户消息指定版本。
func (b *AgentBridge) explicitSkill(ctx context.Context, sess *bridgeSession, name string, versions map[string]string) (*SkillContent, string, error) {
	var restored uint64
	if id, ok := versions[name]; ok {
		var err error
		restored, err = strconv.ParseUint(id, 10, 64)
		if err != nil || restored == 0 {
			return nil, "", skillVersionError(name)
		}
	}
	c, content, err := b.readSkillBody(ctx, sess, name, restored)
	var ec *errcode.Error
	if errors.As(err, &ec) && ec.Code == errcode.ErrSkillNotFound.Code {
		return nil, "", errcode.ErrInvalidParams.WithMsg(fmt.Sprintf("指定技能「%s」不存在或已停用，请移除后重试", truncateRunes(name, 80)))
	}
	return c, content, err
}

// prepareExplicitSkills 仅预读用户明确指定的技能，普通文本及文件路径不触发读取。
// 不截断方法步骤或运行限制，超出保护上限时阻止发送并指出需要调整的技能。
func (b *AgentBridge) prepareExplicitSkills(ctx context.Context, rc RunContext, req PrepareRequest, setup *RunSetup) error {
	chips, err := b.messageChips(req.Message, rc.Mode == model.AgentModePersonal)
	if err != nil {
		return err
	}
	if len(req.SkillVersions) > maxMessageChips {
		return errcode.ErrInvalidParams.WithMsg(fmt.Sprintf("一条消息最多引用 %d 个对象", maxMessageChips))
	}
	if !hasChipType(chips, "skill") {
		return nil
	}
	// 字符上限用于预读保护，给系统、历史和消息留出空间。实际令牌与计费仍由模型代理核算。
	const maxSkillRunes = 24000
	remaining := min(maxSkillRunes, (setup.Model.ContextWindow-setup.Model.MaxTokens)/2)
	var parts []string
	sess := b.platformSession(rc)
	setup.SkillVersions = make(map[string]string)
	for _, ref := range chips {
		if ref.Type != "skill" {
			continue
		}
		c, content, err := b.explicitSkill(ctx, sess, ref.ID, req.SkillVersions)
		if err != nil {
			return err
		}
		remaining -= utf8.RuneCountInString(content) + 2
		if remaining < 0 {
			return errcode.ErrInvalidParams.WithMsg(fmt.Sprintf("本轮放不下技能「%s」的完整说明，请减少所选技能或改用更大上下文的模型", truncateRunes(ref.ID, 80)))
		}
		if c.VersionID != 0 {
			setup.SkillVersions[ref.ID] = strconv.FormatUint(c.VersionID, 10)
		}
		parts = append(parts, content)
	}
	setup.SkillContext = strings.Join(parts, "\n\n")
	return nil
}
