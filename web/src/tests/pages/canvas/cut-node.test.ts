import { expect, test } from "bun:test";
import { emptyTimeline, textClip } from "@/components/timeline-editor/model";
import { cutSummary } from "@/utils/canvas/cut-timeline";
import { serializeGraph } from "@/utils/canvas/canvas-persistence";
import { canLinkNodes } from "@/utils/canvas/link-rule";

test("重叠轨道按结束位置计时，封面取首个可见片段的入点", () => {
  const timeline = emptyTimeline();
  const clip = {
    ...textClip(0),
    type: "video" as const,
    inMs: 2000,
    outMs: 5000,
    host: { assetId: "42", src: "/files/a", label: "A", durationMs: 5000 },
  };
  timeline.tracks[2].clips = [clip];
  timeline.tracks[1].hidden = true;
  timeline.tracks[1].clips = [{ ...clip, id: "hidden" }];
  timeline.tracks[3].clips = [{ ...clip, id: "voice", type: "audio", startMs: 1000 }];
  const summary = cutSummary(timeline);
  expect(summary.count).toBe(3);
  expect(summary.durationMs).toBe(4000);
  expect(summary.cover).toBe(clip);
  const graph = serializeGraph(
    [
      {
        id: "c",
        type: "canvas",
        position: { x: 0, y: 0 },
        data: { kind: "cut", label: "剪辑", timeline },
      },
    ],
    [],
    { x: 0, y: 0, zoom: 1 },
  );
  expect(graph.nodes[0]?.data).toMatchObject({ timeline });
});
test("剪辑接收画面和音频", () => {
  for (const kind of ["image", "video", "audio"] as const)
    expect(canLinkNodes({ kind }, { kind: "cut" })).toBe(true);
  expect(canLinkNodes({ kind: "script" }, { kind: "cut" })).toBe(false);
});
