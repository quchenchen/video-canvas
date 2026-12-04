import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { FilingChannelStats } from "@/api/virtual-human/filing-batch";
import { FilingChannelMetrics } from "@/pages/admin/ai/channels/filing-batch-diagnostics";

const stats: FilingChannelStats = {
  channel: "ark-primary",
  active: 9,
  pending: 2,
  failed: 1,
  completed_tasks: 3,
  avg_task_ms: 2200,
  provider_calls: 8,
  avg_provider_ms: 800,
  failure_reasons: [{ code: "AccessDenied", count: 1 }],
};

describe("渠道备案统计", () => {
  test("展示可识别的渠道名称、已结束成功率及各项样本数", () => {
    const html = renderToStaticMarkup(<FilingChannelMetrics row={stats} title="方舟主渠道" />);

    expect(html).toContain("方舟主渠道");
    expect(html).toContain("ark-primary");
    expect(html).toContain("90%");
    expect(html).toContain("3 张");
    expect(html).toContain("近 7 天方舟平均响应");
    expect(html).toContain("8 次");
    expect(html).toContain("AccessDenied");
  });

  test("没有终态及计时样本时用缺失值，避免被误读为零或 100%", () => {
    const html = renderToStaticMarkup(
      <FilingChannelMetrics
        row={{ ...stats, active: 0, failed: 0, completed_tasks: 0, provider_calls: 0 }}
      />,
    );

    expect(html).toContain("ark-primary");
    expect(html).toContain("暂无已结束图片");
    expect(html.match(/暂无样本/g)).toHaveLength(2);
    expect(html).not.toContain("100%");
  });
});
