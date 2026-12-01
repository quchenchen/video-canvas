import { expect, test } from "bun:test";
import { emptyTimeline, textClip } from "@/components/timeline-editor/model";
import { cutExportBody } from "@/api/canvas/cut-export";
import { canLinkNodes } from "@/utils/canvas/link-rule";
import { deserializeGraph, serializeGraph } from "@/utils/canvas/canvas-persistence";
import { placeCutExport } from "@/utils/canvas/cut-export";
import type { CanvasNode } from "@/types";

test("导出保留裁剪和字幕，且只传素材编号", () => {
  const timeline = emptyTimeline();
  timeline.tracks[0].clips = [
    { ...textClip(1000), text: { text: "片尾", pos: "bottom", style: "subtitle", size: 100 } },
  ];
  timeline.tracks[2].clips = [
    {
      ...textClip(0),
      type: "video",
      text: null,
      inMs: 2000,
      outMs: 5000,
      host: { assetId: "42", src: "/files/private" },
    },
  ];
  const payload = cutExportBody("cut", timeline);
  expect(payload.tracks[0].clips[0]).toMatchObject({ start_ms: 1000, kind: "text", text: "片尾" });
  expect(payload.tracks[2].clips[0]).toMatchObject({
    kind: "asset",
    asset_id: 42,
    in_ms: 2000,
    out_ms: 5000,
  });
  expect(JSON.stringify(payload)).not.toContain("/files/");
});

test("成片作为可播放的独立节点放在剪辑右侧，并连接来源", () => {
  const source: CanvasNode = {
    id: "cut",
    type: "canvas",
    position: { x: 50, y: 30 },
    width: 320,
    data: { kind: "cut", label: "剪辑" },
  };
  const result = placeCutExport(
    source,
    [source],
    {
      id: "42",
      url: "/files/cut.mp4",
      kind: "video",
      mimeType: "video/mp4",
      width: 1280,
      height: 720,
      byteSize: 200,
      durationMs: 3000,
      fileName: "成片.mp4",
    },
    "21",
  );
  expect(result.node.position.x).toBe(450);
  expect(result.node.data).toMatchObject({
    kind: "video",
    label: "剪辑 · 成片",
    status: "done",
    assetId: "42",
    uploaded: true,
  });
  expect(result.edge).toMatchObject({ source: "cut", target: result.node.id });
  expect(canLinkNodes(source.data, { kind: "cut" })).toBe(false);
  expect(result.output).toMatchObject({ assetId: "42", src: "/files/cut.mp4", mediaType: "video" });
  expect(canLinkNodes({ ...source.data, ...result.output }, { kind: "cut" })).toBe(true);
  const graph = serializeGraph([source, result.node], [result.edge], { x: 0, y: 0, zoom: 1 });
  const restored = deserializeGraph(graph).nodes.find((node) => node.id === source.id);
  expect(restored?.data).toMatchObject(result.output);
});
