import { describe, expect, test } from "bun:test";
import {
  filingBatchMatches,
  filingBatchSummary,
  filingItemLabel,
  filingSubmissionItems,
} from "@/utils/virtual-human/filing-batch";

describe("批量备案进度", () => {
  const items = [
    { state: "active" },
    { state: "failed", can_retry: true },
    { state: "confirmation_pending", can_refresh: true },
    { state: "skipped" },
  ];

  test("跳过项、待确认和可重试失败各自计数", () => {
    expect(filingBatchSummary(items)).toMatchObject({
      active: 1,
      retry: 1,
      refresh: 1,
      skipped: 1,
    });
    expect(filingItemLabel("confirmation_pending")).toBe("结果待确认");
  });

  test("一批可以同时进行中且有待处理项", () => {
    expect(filingBatchMatches(items, "running")).toBe(true);
    expect(filingBatchMatches(items, "attention")).toBe(true);
    expect(filingBatchMatches(items, "finished")).toBe(false);
  });

  test("提交只确认可用项，并携带预检的名额跳过原因", () => {
    expect(
      filingSubmissionItems(
        [{ asset_id: 1 }, { asset_id: 2 }, { asset_id: 3 }],
        [
          { state: "ready" },
          { state: "skipped", reason: "image_limit" },
          { state: "skipped", reason: "asset_missing" },
        ],
      ),
    ).toEqual([
      { asset_id: 1, skip: false },
      { asset_id: 2, skip: true, skip_reason: "image_limit" },
      { asset_id: 3, skip: true },
    ]);
  });
});
