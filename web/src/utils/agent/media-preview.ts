import type { AgentWatchTaskDto } from "@/api/agent/type";
import type { RefNode } from "./selection-refs";
import type { SummaryCard } from "./card";
import i18n from "i18next";
import type { NodeStoryboard, NodeOutput } from "@/types";
import { clampDuration } from "@/utils/storyboard/shots";
import { serializeChip } from "./chips";

/** 试剪只调整草稿。镜头时长用十分之一秒，避免重复加减漂移。 */
export type Pace = "brisk" | "suspense" | "gentle";
/** 色调名称仅映射到预置滤镜和已翻译的生成要求。 */
export type Look = "cool" | "warm" | "mono";

/** 按用户原有时长等比例调整。三镜里给回头的中间一镜留足时间。 */
export function timingDraft(board: NodeStoryboard, pace: Pace): number[] {
  const weights = { brisk: [0.5, 1, 0.75], suspense: [0.75, 1.75, 1], gentle: [1.25, 2, 1.25] }[
    pace
  ];
  const middle = Math.floor(board.shots.length / 2);
  return board.shots.map((shot, index) =>
    Math.round(
      clampDuration(shot.duration * weights[index < middle ? 0 : index === middle ? 1 : 2]) * 10,
    ),
  );
}

/** 调整指定镜头，遵守分镜表的时长上下限。 */
export function adjustTime(draft: number[], index: number, delta: number) {
  return draft.map((value, i) =>
    i === index ? Math.round(clampDuration((value + delta) / 10) * 10) : value,
  );
}

/** 每个镜头占据左闭右开的时间段，播放结束返回 -1。 */
export function playIndex(draft: number[], ms: number) {
  let elapsed = 0;
  return draft.findIndex((duration) => (elapsed += duration * 100) > ms);
}

/** 分镜表的行号会随排序变化，应用时连同快照校验，永远不拿旧数组覆盖新内容。 */
export function retime(
  base: NodeStoryboard,
  current: NodeStoryboard | undefined,
  draft: number[],
): NodeStoryboard | null {
  if (
    !current ||
    current.shots.length !== draft.length ||
    draft.length === 0 ||
    draft.some((v) => !Number.isInteger(v) || v !== Math.round(clampDuration(v / 10) * 10))
  )
    return null;
  if (base !== current && JSON.stringify(base.shots) !== JSON.stringify(current.shots)) return null;
  return {
    ...current,
    shots: current.shots.map((shot, index) => ({ ...shot, duration: draft[index] / 10 })),
  };
}

/** 只展示指定任务的输出。找不到上一版时不拼凑一张原图。 */
export function matchedOutputs(outputs: NodeOutput[] | undefined, taskId: string) {
  if (!outputs || !taskId) return null;
  const index = outputs.findIndex((o) => o.taskId === taskId && o.mediaType === "image" && !!o.src);
  if (index < 0) return null;
  const prior = outputs
    .slice(0, index)
    .findLast((o) => o.mediaType === "image" && o.taskId !== taskId && o.src);
  return { before: prior?.src ?? null, after: outputs[index].src };
}

/** 明确引用实际选中的节点。生成仍须由 Agent 按现有流程询价并经用户批准。 */
export function lookMessage(nodes: { id: string; label: string }[], look: Look) {
  if (!nodes.length || nodes.some((n) => !n.id || /[\s()]/.test(n.id))) return "";
  const targets = nodes
    .map((n) => serializeChip({ type: "node", name: n.label, id: n.id }))
    .join(" ");
  return i18n.t("agent:preview.requestMessage", { targets, look: i18n.t(`agent:preview.${look}`) });
}

/** 批次标识与对外审批 id 的编码可能不同。只根据此审批实际提交的任务和节点二元组对账。 */
export function previewTasks(result: unknown, watches: AgentWatchTaskDto[]) {
  if (!result || typeof result !== "object" || !("tasks" in result) || !Array.isArray(result.tasks))
    return [];
  return result.tasks.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || !("node_id" in item) || !("task_id" in item))
      return [];
    const id = item.node_id,
      task = item.task_id;
    if (typeof id !== "string" || !id || typeof task !== "string" || !task) return [];
    const watch = watches.find((t) => t.task_id === task && t.node_id === id);
    const failed =
      watch?.status === "settled" &&
      (watch.task_status === "failed" ||
        watch.task_status === "expired" ||
        watch.task_status === "canceled");
    return [{ id, task, failed }];
  });
}

/** 从已有选区本地进入预览，不上传画布、不新建 Agent 运行。 */
export function selectionPreview(
  ids: readonly string[],
  refs: readonly RefNode[],
): SummaryCard | null {
  if (!ids.length || ids.length > 12 || new Set(ids).size !== ids.length) return null;
  const targets = ids.map((id) => refs.find((r) => r.id === id));
  const board = ids.length === 1 && targets[0]?.kind === "storyboard";
  if (!board && !targets.every((n) => n?.kind === "image")) return null;
  return {
    kind: "summary",
    title: i18n.t(board ? "agent:preview.timeSelection" : "agent:preview.lookSelection"),
    notes: [],
    sources: [],
    tone: "info",
    preview: board ? "shot_timing" : "look_preview",
    rows: ids.map((key, i) => ({
      label: String(i + 1),
      value: targets[i]?.label || key,
      ref: { type: "node", key },
    })),
  };
}
