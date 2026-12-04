import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

import type { ActivityDto, ActivityPeriod, ActivityPeriodDto } from "@/api/me/type";
import { ActivityHeatmap } from "@/components/profile/activity-heatmap";

import { installDom } from "../../helpers/dom";

const DATA: ActivityDto = {
  tz: "Asia/Shanghai",
  start: "2025-10-05",
  end: "2026-10-09",
  years: [2025, 2026],
  total: 14,
  days: [
    { date: "2026-10-08", count: 12, image: 8, video: 3, audio: 1, text: 0 },
    { date: "2026-10-09", count: 2, image: 2, video: 0, audio: 0, text: 0 },
  ],
};

const html = (data: ActivityDto, year: number | null = null) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ActivityHeatmap data={data} year={year} />
    </MemoryRouter>,
  );

const periodHtml = (period: ActivityPeriod, buckets: ActivityPeriodDto["buckets"]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ActivityHeatmap
        data={{
          tz: "Asia/Shanghai",
          start: buckets[0].start,
          end: buckets.at(-1)!.end,
          as_of: buckets.at(-1)!.end,
          years: [2026],
          total_credits: buckets.reduce((sum, bucket) => sum + bucket.credits, 0),
          buckets,
        }}
        period={period}
        selectedBucket={0}
        onSelect={() => undefined}
      />
    </MemoryRouter>,
  );

const emptyCounts = { count: 0, image: 0, video: 0, text: 0, audio: 0 };

test("跨日刷新后键盘仍操作实际聚焦的格子", async () => {
  const dom = await installDom();
  const container = dom.win.document.createElement("div");
  dom.win.document.body.append(container);
  const root = dom.createRoot(container);
  const selection: number[] = [];
  const render = (day: string) => {
    const midnight = `${day}T00:00:00+08:00`;
    const nextHour = `${day}T01:00:00+08:00`;
    const twoHours = `${day}T02:00:00+08:00`;
    root.render(
      <MemoryRouter>
        <ActivityHeatmap
          period="today"
          data={{
            tz: "Asia/Shanghai",
            start: midnight,
            end: twoHours,
            as_of: twoHours,
            years: [2026],
            total_credits: 0,
            buckets: [
              { ...emptyCounts, start: midnight, end: nextHour, credits: 0 },
              { ...emptyCounts, start: nextHour, end: twoHours, credits: 0 },
            ],
          }}
          selectedBucket={null}
          onSelect={(index) => selection.push(index)}
        />
      </MemoryRouter>,
    );
  };
  try {
    await dom.act(() => render("2026-10-09"));
    const first = container.querySelector<SVGElement>('[role="gridcell"]')!;
    await dom.act(() => first.focus());
    await dom.act(() => render("2026-10-10"));
    expect(dom.win.document.activeElement === first).toBe(true);
    await dom.act(() => {
      first.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(selection).toEqual([0]);
  } finally {
    await dom.act(() => root.unmount());
    dom.restore();
  }
});

describe("热力图组件", () => {
  test("是 ARIA grid，7 行，每格 aria-label 与 tooltip 文案一致", () => {
    const out = html(DATA);
    expect(out).toContain('role="grid"');
    expect(out.match(/role="row"/g)?.length).toBe(7);
    expect(out).toContain(
      'aria-label="2026年10月8日 星期四 · 12 次生成，图片 8 · 视频 3 · 音频 1"',
    );
    expect(out).toContain('aria-label="2026年10月7日 · 无生成"');
  });

  test("roving tabindex：只有最近一天可 Tab 聚焦", () => {
    const out = html(DATA);
    expect(out.match(/tabindex="0"/g)?.length).toBe(1);
    expect(out).toMatch(/<rect[^>]*tabindex="0"[^>]*data-date="2026-10-09"/);
  });

  test("未来日期不渲染", () => {
    expect(html(DATA)).not.toContain('data-date="2026-10-10"');
  });

  test("汇总行：最近一年显示当前连续；选了年份不显示", () => {
    const recent = html(DATA);
    expect(recent).toContain("过去一年共");
    expect(recent).toContain("活跃 2 天");
    expect(recent).toContain("当前连续 2 天");
    const year = html({ ...DATA, start: "2026-01-01", end: "2026-10-09" }, 2026);
    expect(year).toContain("2026 年共");
    expect(year).not.toContain("当前连续");
  });

  test("SVG 右侧留白：最后一列的月份标签不会被裁掉", () => {
    // 2026-10-09 是周五，最近一年的最后一列从 10-04（周日）开始，正好是 10 月的第一个周日，标签 "10月" 画在最后一列
    const out = html(DATA);
    const width = Number(out.match(/<svg[^>]*width="(\d+)"/)?.[1]);
    // 一年里 "10月" 会出现两次（第一列和最后一列），要取最后一个
    const labels = [...out.matchAll(/<text[^>]*x="(\d+)"[^>]*>10月<\/text>/g)];
    expect(labels.length).toBe(2);
    const labelX = Number(labels[labels.length - 1]![1]);
    // "10月" 在 10px 字号下约 20px 宽，右侧至少留出这么多，不然超出 SVG 的部分被裁掉
    expect(width - labelX).toBeGreaterThanOrEqual(20);
  });

  test("没有任何生成时提示去画布里试试", () => {
    const out = html({ ...DATA, total: 0, days: [] }).replace(/<[^>]+>/g, "");
    expect(out).toContain("还没有生成记录，去画布里试试");
  });

  test("小时热力图显示零次生成格子的已结算积分和选中状态", () => {
    const start = "2026-10-09T00:00:00+08:00";
    const end = "2026-10-09T01:00:00+08:00";
    const out = periodHtml("today", [{ start, end, ...emptyCounts, credits: 470 }]);
    expect(out).toContain('aria-rowcount="1"');
    expect(out).toContain('aria-selected="true"');
    expect(out).toContain("00:00 至 01:00 · 无生成，已结算 470 积分");
    expect(out).not.toContain('aria-haspopup="dialog"');
  });

  test("近 30 天按本地日期渲染 31 格，首尾提示实际时间", () => {
    const day = (index: number) =>
      new Date(Date.UTC(2026, 10, 2 + index)).toISOString().slice(0, 10);
    const buckets = Array.from({ length: 31 }, (_, index) => ({
      ...emptyCounts,
      start: `${day(index)}T${index === 0 ? "18:30" : "00:00"}:00+08:00`,
      end: index === 30 ? `${day(index)}T18:30:00+08:00` : `${day(index + 1)}T00:00:00+08:00`,
      credits: 10,
    }));
    const out = periodHtml("30d", buckets);
    expect(out).toContain('aria-rowcount="7"');
    expect(out.match(/role="gridcell"/g)).toHaveLength(31);
    expect(out).toContain("2026年11月2日 18:30 至 24:00");
    expect(out).toContain("2026年12月2日 00:00 至 18:30");
  });

  test("回拨日重复小时显示各自的 UTC 偏移与积分", () => {
    const first = "2026-11-01T01:00:00-04:00";
    const second = "2026-11-01T01:00:00-05:00";
    const out = periodHtml("today", [
      { ...emptyCounts, start: first, end: second, credits: 10 },
      { ...emptyCounts, start: second, end: "2026-11-01T02:00:00-05:00", credits: 20 },
    ]);
    expect(out).toContain("01:00 (-04:00) 至 01:00 (-05:00) · 无生成，已结算 10 积分");
    expect(out).toContain("01:00 (-05:00) 至 02:00 (-05:00) · 无生成，已结算 20 积分");
  });

  test("近 30 天首格在午夜后第一分钟仍显示实际起点", () => {
    const out = periodHtml("30d", [
      {
        ...emptyCounts,
        start: "2026-11-02T00:00:30+08:00",
        end: "2026-11-03T00:00:00+08:00",
        credits: 10,
      },
    ]);
    expect(out).toContain("2026年11月2日 00:00:30 至 24:00");
  });
});
