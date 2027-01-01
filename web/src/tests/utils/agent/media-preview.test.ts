import { test, expect } from "bun:test";
import { parseCard } from "@/utils/agent/card";
import {
  previewTasks,
  selectionPreview,
  timingDraft,
  retime,
  adjustTime,
  playIndex,
  matchedOutputs,
  lookMessage,
} from "@/utils/agent/media-preview";
import type { NodeStoryboard } from "@/types/storyboard";

const row = { label: "镜头", value: "回头", ref: { type: "node", key: "n1" } };
const summary = { kind: "summary", title: "试试", rows: [row] };
const board: NodeStoryboard = {
  shots: ["a", "b", "c"].map((id) => ({
    id,
    duration: 2,
    scene: id,
    action: "",
    shot: "",
    camera: "",
    dialogue: "",
    imageNodeId: "img" + id,
  })),
};
test("有明确节点引用才增强摘要，非法或未知预览退回文字", () => {
  for (const preview of ["shot_timing", "look_preview"]) {
    expect(parseCard({ ...summary, preview })).toMatchObject({ preview });
    for (const rows of [
      [row, row],
      [{ ...row, ref: null }],
      [{ ...row, ref: { type: "model", key: "m" } }],
      [{ ...row, ref: { type: "node", key: "bad)" } }],
    ])
      expect(parseCard({ ...summary, preview, rows })).toEqual(parseCard({ ...summary, rows }));
  }
  expect(parseCard({ ...summary, preview: "html" })).toEqual(parseCard(summary));
});
test("预览的时长以十分之一秒计，微调有边界，连播按每镜自己的时长切换", () => {
  const d = timingDraft(board, "suspense");
  expect(d).toEqual([15, 35, 20]);
  expect(timingDraft(board, "brisk")).toEqual([10, 20, 15]);
  expect(timingDraft(board, "gentle")).toEqual([25, 40, 25]);
  expect(adjustTime([10, 599, 20], 1, 5)).toEqual([10, 600, 20]);
  expect(adjustTime([11], 0, -5)).toEqual([10]);
  expect([0, 1499, 1500, 4999, 5000, 6999, 7000].map((ms) => playIndex(d, ms))).toEqual([
    0, 0, 1, 1, 2, 2, -1,
  ]);
  expect(board.shots[1].duration).toBe(2);
});
test("时长提交只改 duration，拒绝旧镜头顺序、其他人的修改及不完整时长", () => {
  const draft = timingDraft(board, "suspense");
  const next = retime(board, board, draft);
  expect(next?.shots[1]).toEqual({ ...board.shots[1], duration: 3.5 });
  expect(retime(board, { shots: board.shots.toReversed() }, draft)).toBeNull();
  expect(
    retime(board, { shots: board.shots.map((s) => ({ ...s, scene: "变了" })) }, draft),
  ).toBeNull();
  for (const bad of [[1], [10, 20, 1000], [10, NaN, 10], [10, 15.5, 10]])
    expect(retime(board, board, bad)).toBeNull();
});
test("对比只使用审批指定任务的图片，后续版本不会冒充生成结果", () => {
  const outputs = ["1", "2", "3"].map((id) => ({
    id,
    src: id,
    taskId: id,
    assetId: id,
    mediaType: "image" as const,
    createdAt: +id,
  }));
  expect(matchedOutputs(outputs, "2")).toEqual({ before: "1", after: "2" });
  expect(matchedOutputs(outputs, "4")).toBeNull();
  expect(matchedOutputs(outputs, "1")).toEqual({ before: null, after: "1" });
});
test("试色只携带勾选的节点，空范围不发出申请", () => {
  expect(lookMessage([], "cool")).toBe("");
  const msg = lookMessage([{ id: "n1", label: "甲" }], "warm");
  expect(msg).toContain("@[甲](node:n1)");
  expect(msg).toContain("暖");
  expect(msg).toContain("确认");
});

test("生成回执只认合法的任务、节点组合，未结束不提供重试", () => {
  const result = {
    tasks: [
      { task_id: "9", node_id: "a" },
      { task_id: 99, node_id: "x" },
      { task_id: "10", node_id: "b" },
    ],
  };
  const tasks = previewTasks(result, [
    { task_id: "9", node_id: "a", status: "settled", task_status: "failed", label: "镜头一" },
    { task_id: "10", node_id: "c", status: "settled", task_status: "failed", label: "旧节点" },
  ]);
  expect(tasks).toEqual([
    { id: "a", task: "9", failed: true },
    { id: "b", task: "10", failed: false },
  ]);
  expect(previewTasks({}, [])).toEqual([]);
});

test("选中单张分镜表或一组图片时可以直接试，混合选择、超量或失效引用不代选", () => {
  const refs = [
    { id: "a", kind: "storyboard" as const, label: "分镜表" },
    { id: "b", kind: "image" as const, label: "夜景" },
  ];
  expect(selectionPreview(["a"], refs)?.preview).toBe("shot_timing");
  expect(selectionPreview(["b"], refs)?.rows[0].ref?.key).toBe("b");
  for (const ids of [[], ["a", "b"], ["c"], Array(13).fill("b")])
    expect(selectionPreview(ids, refs)).toBeNull();
});
