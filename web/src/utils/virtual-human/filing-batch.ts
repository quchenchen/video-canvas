import type { FilingBatchInput, FilingBatchItem } from "@/api/virtual-human/filing-batch";

export type FilingBatchFilter = "all" | "running" | "attention" | "finished";
type StatusItem = Pick<FilingBatchItem, "state" | "can_retry" | "can_refresh">;

const labels: Record<string, string> = {
  ready: "可提交",
  queued: "排队中",
  submitting: "排队中",
  sending: "正在提交",
  retrying: "等待自动重试",
  processing: "方舟处理中",
  confirmation_pending: "结果待确认",
  active: "可用",
  failed: "需处理",
  submission_failed: "提交失败",
  processing_failed: "处理失败",
  paused: "已暂停",
  skipped: "已跳过",
  removed: "已移除",
};

const reasons: Record<string, string> = {
  duplicate_selected: "本批次已选过这张图片",
  already_enrolled: "这张图片已在真人库",
  already_pending: "这张图片正在备案",
  asset_missing: "素材不存在或无法访问",
  image_only: "请选择图片",
  invalid_name: "请输入 1–30 个字的真人名称",
  image_limit: "当前真人没有剩余图片名额",
  human_limit: "真人数量已达上限",
  invalid_image: "图片不符合备案要求",
  excluded: "本次未选中提交",
};

export const filingItemLabel = (state: string) => labels[state] ?? state;
export const filingItemReason = (reason: string) => reasons[reason] ?? reason;

export function filingSubmissionItems(
  items: FilingBatchInput["items"],
  preview: readonly Pick<FilingBatchItem, "state" | "reason">[],
): FilingBatchInput["items"] {
  return items.map((item, index) => {
    const { state, reason } = preview[index] ?? {};
    return {
      ...item,
      skip: state !== "ready",
      ...(reason === "image_limit" || reason === "human_limit" ? { skip_reason: reason } : {}),
    };
  });
}

export function formatFilingDuration(milliseconds: number) {
  if (milliseconds < 1000) return `${milliseconds} 毫秒`;
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function filingBatchSummary(items: StatusItem[]) {
  const summary = {
    active: 0,
    running: 0,
    failed: 0,
    uncertain: 0,
    skipped: 0,
    removed: 0,
    retry: 0,
    refresh: 0,
    queued: 0,
    processingAwaitingRefresh: 0,
  };
  for (const item of items) {
    if (item.can_retry) summary.retry++;
    if (item.can_refresh) summary.refresh++;
    switch (item.state) {
      case "active":
        summary.active++;
        break;
      case "failed":
        summary.failed++;
        break;
      case "skipped":
        summary.skipped++;
        break;
      case "removed":
        summary.removed++;
        break;
      case "confirmation_pending":
        summary.uncertain++;
        break;
      default:
        summary.running++;
        if (item.state === "processing" && item.can_refresh) summary.processingAwaitingRefresh++;
        if (["queued", "retrying", "paused"].includes(item.state)) summary.queued++;
    }
  }
  return summary;
}

export function filingBatchMatches(items: StatusItem[], filter: FilingBatchFilter) {
  const summary = filingBatchSummary(items);
  const ongoing = summary.running + summary.uncertain > 0;
  switch (filter) {
    case "running":
      return ongoing;
    case "attention":
      return (
        summary.failed + summary.uncertain + summary.skipped + summary.processingAwaitingRefresh > 0
      );
    case "finished":
      return !ongoing;
    default:
      return true;
  }
}

export function defaultFilingName(fileName: string | null) {
  return Array.from((fileName ?? "").replace(/\.[^.]+$/, "").trim())
    .slice(0, 30)
    .join("");
}
