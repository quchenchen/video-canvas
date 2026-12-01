import { describe, expect, test } from "bun:test";

import {
  channelGuide,
  guideStep,
  readGuideProgress,
  writeGuideProgress,
} from "@/pages/admin/onboarding/steps";

const configured = { key: "configured", enabled: true, secret_set: true };
const noKey = { key: "empty", enabled: true, secret_set: false };
const off = { key: "off", enabled: false, secret_set: true };
const agent = { key: "agent-draft", channel: configured.key, kind: "agent" };

describe("后台新手导航", () => {
  test("等清单和渠道加载，有可用 Agent 才交接", () => {
    const draft = channelGuide(configured, [configured], [agent], true);
    expect(guideStep("loading", true, draft)).toBe(null);
    expect(guideStep("error", true, draft)?.step).toBe("retry");
    expect(guideStep("empty", true, null)).toBe(null);
    expect(guideStep("empty", true, draft)).toEqual({ step: "draft", model: agent.key });
    expect(guideStep("ready", true, draft)?.step).toBe("assistant");
    expect(guideStep("empty", false, draft)?.step).toBe("intro");
  });

  test("有可用渠道时跳过配置 Key，复用尚未上线的 Agent", () => {
    expect(channelGuide(noKey, [noKey, configured], [agent], true)).toEqual({
      step: "select",
      channel: configured.key,
    });
    expect(channelGuide(configured, [configured], [agent], true)).toEqual({
      step: "draft",
      model: agent.key,
    });
    expect(
      channelGuide(configured, [configured], [agent, { ...agent, key: "other" }], true),
    ).toEqual({
      step: "draft-list",
    });
    expect(channelGuide(configured, [configured], [{ ...agent, kind: "image" }], true)).toEqual({
      step: "new-model",
    });
  });

  test("角色与当前渠道状态决定下一步", () => {
    expect(channelGuide(null, [], [], true)).toEqual({ step: "new-channel" });
    expect(channelGuide(noKey, [noKey], [], true)).toEqual({ step: "key" });
    expect(channelGuide(off, [off], [], true)).toEqual({ step: "enable-channel" });
    expect(channelGuide(null, [], [], false)).toEqual({ step: "restricted" });
    expect(channelGuide(noKey, [noKey], [], false)).toEqual({ step: "restricted" });
    expect(channelGuide(noKey, [noKey, configured], [], false)).toEqual({
      step: "select",
      channel: configured.key,
    });
  });

  test("进度按管理员隔离，存储不可用时不自动弹出", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: data.set.bind(data),
    };
    expect(readGuideProgress(1, storage)).toBe("unseen");
    writeGuideProgress(1, "started", storage);
    expect(readGuideProgress(1, storage)).toBe("started");
    expect(readGuideProgress(2, storage)).toBe("unseen");
    writeGuideProgress(1, "completed", storage);
    expect(readGuideProgress(1, storage)).toBe("completed");
    expect(readGuideProgress(1, null)).toBe("completed");
  });
});
