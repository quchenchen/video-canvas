import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { AdminStats } from "@/api/admin/ai/type";
import { OnboardingSteps, type OnboardingStep } from "@/pages/admin/ai/overview/onboarding-steps";
import { ShareRanking } from "@/pages/admin/ai/overview/share-ranking";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

const step = (title: string, ok: boolean): OnboardingStep => ({
  title,
  ok,
  stat: `${title} 统计`,
  short: title,
  action: null,
});

const onboarding = (steps: OnboardingStep[]) =>
  renderToStaticMarkup(<OnboardingSteps steps={steps} ready onNavigate={() => {}} />);

describe("总览 · 上线引导", () => {
  test("三步都完成后整块不显示，不再占一行", () => {
    expect(
      onboarding([step("接入平台", true), step("配置渠道", true), step("上线模型", true)]),
    ).toBe("");
  });

  test("有一步没完成时显示三步大卡", () => {
    const out = onboarding([
      step("接入平台", true),
      step("配置渠道", false),
      step("上线模型", false),
    ]);
    expect(out).toContain("上线进度");
    expect(out).toContain("配置渠道 统计");
  });
});

const stats: AdminStats = {
  days: 7,
  daily: [],
  by_model: [
    { model: "a", label: "gpt-image-2.5", count: 75 },
    { model: "b", label: "seed-audio-1.0", count: 25 },
  ],
  by_kind: [{ kind: "image", count: 100 }],
};

const ranking = (s: AdminStats) =>
  renderToStaticMarkup(<ShareRanking stats={s} status="ready" onRetry={() => {}} />);

describe("总览 · 调用排行", () => {
  test("头部给出总调用次数，每行给出次数与占比", () => {
    const out = ranking(stats);
    expect(out).toContain("100");
    expect(out).toContain("gpt-image-2.5");
    expect(out).toContain("75.0%");
    expect(out).toContain("25.0%");
  });

  test("用横向占比条展示，不再画环形图", () => {
    const out = ranking(stats);
    expect(out.match(/data-slot="share-bar"/g)?.length).toBe(2);
    expect(out).not.toContain("recharts-pie");
  });

  test("没有任务时只显示空状态", () => {
    const out = ranking({ ...stats, by_model: [], by_kind: [] });
    expect(out).toContain("这段时间还没有任务");
    expect(out).not.toContain('data-slot="share-bar"');
  });
});

test("总览卡片以内容宽度调整列数，窄卡片的待处理操作可以换行", async () => {
  const dom = await installStaticMotionDom();
  const { MemoryRouter } = await import("react-router");
  const { default: OverviewPage } = await import("@/pages/admin/ai/overview");
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url.endsWith("/stats")) return stats;
    if (url.endsWith("/overview"))
      return {
        plugins: { total: 1, usable: 1 },
        channels: { total: 1, usable: 1, no_key: 0 },
        models: { total: 3, online: 3, broken: 0, pending: 0 },
        channel_briefs: [],
        todos: [
          {
            id: "update",
            tone: "info",
            text: "New API 视频 v1.1.1 可用，3 个模型还在旧版本",
            action: { kind: "upgrade-plugin" },
          },
        ],
      };
    return [];
  });
  try {
    const view = await dom.mount(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );
    try {
      const cards = view.container.querySelector('[aria-label="调用与渠道"]');
      expect(cards?.closest(".\\@container\\/overview")).not.toBeNull();
      expect(cards?.classList.contains("@[60rem]/overview:grid-cols-3")).toBe(true);
      expect(cards?.classList.contains("lg:grid-cols-3")).toBe(false);
      const todo = cards?.querySelector('[data-slot="todo-list"]');
      expect(todo?.closest(".\\@container\\/todo")).not.toBeNull();
      expect(
        todo?.querySelector("li button")?.classList.contains("@[18rem]/todo:col-start-3"),
      ).toBe(true);
      expect(todo?.querySelector("li")?.textContent).toContain("3 个模型还在旧版本");
    } finally {
      await view.unmount();
    }
  } finally {
    get.mockRestore();
    dom.restore();
  }
});
