import { describe, expect, test } from "bun:test";

import { channelSummary } from "@/utils/admin/channel-summary";

describe("channelSummary", () => {
  test("列出模型数和 Key 把数，不用点开详情", () => {
    expect(channelSummary(5, 3)).toBe("5 个模型 · 3 把 Key");
  });

  test("老后端没有 key_count 时按 0 显示", () => {
    expect(channelSummary(2, undefined)).toBe("2 个模型 · 0 把 Key");
  });
});
