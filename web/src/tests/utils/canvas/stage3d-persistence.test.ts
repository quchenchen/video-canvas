import { describe, expect, test } from "bun:test";

import type { CanvasNode } from "@/types";
import { deserializeGraph, serializeGraph } from "@/utils/canvas/canvas-persistence";
import { createDefaultScene } from "@/utils/director/scene";
import { migrateDirectorScene } from "@/utils/stage3d/migrate";

const viewport = { x: 0, y: 0, zoom: 1 };

function directorNode(): CanvasNode {
  let n = 0;
  const scene = createDefaultScene(() => `id${++n}`);
  const stage3d = migrateDirectorScene(scene);
  return {
    id: "d1",
    type: "canvas",
    position: { x: 10, y: 20 },
    data: { kind: "director", label: "导演台1", scene, stage3d },
  };
}

describe("导演台 Stage3D 持久化", () => {
  test("stage3d 与 scene 一起存下、读回保持不变", () => {
    const node = directorNode();
    const graph = serializeGraph([node], [], viewport);
    const saved = graph.nodes[0] as { data: { stage3d?: unknown } };
    expect(saved.data.stage3d).toBeDefined();
    const restored = deserializeGraph(JSON.parse(JSON.stringify(graph))).nodes[0] as CanvasNode;
    expect(restored.data.stage3d).toEqual(node.data.stage3d);
    expect(restored.data.scene).toEqual(node.data.scene);
  });

  test("未知版本或损坏的 stage3d 原样保留，不被整图保存丢弃", () => {
    const node = directorNode();
    const graph = serializeGraph([node], [], viewport);
    const raw = JSON.parse(JSON.stringify(graph));
    const unknown = { version: 99, duration: 5, payload: { keep: true } };
    raw.nodes[0].data.stage3d = unknown;
    const restored = deserializeGraph(raw).nodes[0] as CanvasNode;
    expect(restored.data.stage3d).toEqual(unknown);
    expect(restored.data.scene?.characters).toHaveLength(1);
    const again = deserializeGraph(
      JSON.parse(JSON.stringify(serializeGraph([restored], [], viewport))),
    ).nodes[0] as CanvasNode;
    expect(again.data.stage3d).toEqual(unknown);

    const primitiveRaw = JSON.parse(JSON.stringify(graph));
    primitiveRaw.nodes[0].data.stage3d = "broken-stage3d";
    const primitive = deserializeGraph(primitiveRaw).nodes[0] as CanvasNode;
    expect(primitive.data.stage3d).toBe("broken-stage3d");
  });

  test("已有 v1 stage3d 原样保留等待显式迁移，不在读取时自动升级", () => {
    const node = directorNode();
    const graph = serializeGraph([node], [], viewport);
    const raw = JSON.parse(JSON.stringify(graph));
    const v1 = {
      version: 1,
      duration: 5,
      activeCameraId: "c1",
      actors: [],
      cameras: [],
      props: [],
      custom: "keep-me",
    };
    raw.nodes[0].data.stage3d = v1;
    const restored = deserializeGraph(raw).nodes[0] as CanvasNode;
    expect(restored.data.stage3d).toEqual(v1);
    const again = deserializeGraph(
      JSON.parse(JSON.stringify(serializeGraph([restored], [], viewport))),
    ).nodes[0] as CanvasNode;
    expect(again.data.stage3d).toEqual(v1);
  });

  test("旧的导演台节点没有 stage3d 时读回仍然只有 scene", () => {
    const node = directorNode();
    delete node.data?.stage3d;
    const restored = deserializeGraph(
      JSON.parse(JSON.stringify(serializeGraph([node], [], viewport))),
    ).nodes[0] as CanvasNode;
    expect(restored.data?.stage3d).toBeUndefined();
    expect(restored.data?.scene?.version).toBe(1);
  });

  test("其他种类的节点不带 stage3d", () => {
    const image: CanvasNode = {
      id: "i1",
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "image", label: "图片" },
    };
    const restored = deserializeGraph(
      JSON.parse(JSON.stringify(serializeGraph([image], [], viewport))),
    ).nodes[0] as CanvasNode;
    expect(restored.data?.stage3d).toBeUndefined();
  });

  test("旧场景正常读档剔除坏帧；非法旧场景回退默认场景且不注入 stage3d", () => {
    let n = 0;
    const scene = createDefaultScene(() => `old${++n}`);
    scene.cameras[0].keys = [
      { ...scene.cameras[0], t: -1, ease: "smooth" },
      { ...scene.cameras[0], t: 1, ease: "smooth" },
    ];
    const node: CanvasNode = {
      id: "d1",
      type: "canvas",
      position: { x: 10, y: 20 },
      data: { kind: "director", label: "导演台1", scene },
    };
    const graph = serializeGraph([node], [], viewport);
    const raw = JSON.parse(JSON.stringify(graph));
    raw.nodes[0].data.scene.cameras[0].keys[0].t = -1;
    raw.nodes[0].data.scene.cameras[0].keys[1].x = "bad";
    const restored = deserializeGraph(raw).nodes[0] as CanvasNode;
    expect(restored.data?.stage3d).toBeUndefined();
    expect(restored.data?.scene?.cameras[0].keys).toEqual([]);

    const brokenRaw = JSON.parse(JSON.stringify(graph));
    brokenRaw.nodes[0].data.scene = {
      version: 1,
      duration: 6,
      characters: [{ id: "bad" }],
      props: [],
      cameras: [],
      activeCameraId: "missing",
    };
    const broken = deserializeGraph(brokenRaw).nodes[0] as CanvasNode;
    expect(broken.data?.stage3d).toBeUndefined();
    expect(broken.data?.scene?.characters.length).toBeGreaterThan(0);
    expect(Number.isFinite(broken.data?.scene?.characters[0].x)).toBe(true);
    expect(Number.isFinite(broken.data?.scene?.characters[0].scale)).toBe(true);
  });
});
