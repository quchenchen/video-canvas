import { expect, test } from "bun:test";
import { makeTask } from "@/tests/utils/tasks/fixtures";
import type { CanvasNodeData } from "@/types";
import { deriveVideoNodeView } from "@/utils/tasks/node-view";
import { boundSegmentVideo, segmentVideoPreview } from "@/utils/drama/segment-video";
test("只有原片段节点能回写采用或提交片段任务，复制出来的是普通视频", () => {
  const video = { segmentId: "s1", revision: 3 };
  const data = { kind: "video" as const, label: "视频", drama: { episodes: [1], video } };
  expect(boundSegmentVideo("video_s1", data)).toEqual(video);
  expect(boundSegmentVideo("copy", data)).toBeUndefined();
});

test("列表里已有采用版时，再生成一版，画布主预览跟随最新任务并保留采用素材", () => {
  const data: CanvasNodeData = {
    kind: "video",
    label: "第一段",
    drama: { episodes: [1], video: { segmentId: "s1", revision: 2 } },
    status: "done",
    src: "/files/chosen.mp4",
    assetId: "41",
    activeOutputId: "41",
    taskId: "11",
    pendingTaskIds: ["11", "12"],
  };
  const pending = segmentVideoPreview("video_s1", data);
  expect(pending.taskId).toBe("12");
  const task = makeTask({ id: 12, status: "running", submitted_at: "2026-11-30T10:00:00Z" });
  expect(deriveVideoNodeView(pending, task, Date.parse("2026-11-30T10:00:07Z"))).toMatchObject({
    phase: "running",
    elapsedMs: 7000,
  });
  expect(data.status).toBe("done");
  expect(pending.assetId).toBe("41");
  expect(segmentVideoPreview("copy", data)).toBe(data);
  const settled = { ...data, pendingTaskIds: undefined, taskId: undefined };
  expect(deriveVideoNodeView(segmentVideoPreview("video_s1", settled), undefined, 0)).toEqual({
    phase: "done",
    src: "/files/chosen.mp4",
  });
});
