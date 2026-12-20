import { describe, expect, test } from "bun:test";

import type { CanvasNode, FlowNode, Stage3DSnapshot } from "@/types";
import { canAddToLibrary } from "@/utils/canvas/library-entry";
import {
  STAGE3D_MAX_SNAPSHOTS,
  buildSnapshotSendNodes,
  checkSnapshotQuota,
  nextSnapshotLabel,
  remainingSnapshotSlots,
} from "@/utils/stage3d/snapshots";

const source: CanvasNode = {
  id: "director",
  type: "canvas",
  position: { x: 0, y: 0 },
  measured: { width: 576, height: 324 },
  data: { kind: "director", label: "导演台1" },
};

const snapshot = (id: string, assetId: string, label: string): Stage3DSnapshot => ({
  id,
  cameraId: "cam",
  label,
  assetId,
  createdAt: "2026-12-19T00:00:00.000Z",
});

const fill = (count: number): Stage3DSnapshot[] =>
  Array.from({ length: count }, (_, index) =>
    snapshot(`s${index}`, `asset-${index}`, `快照${index}`),
  );

const ids = (prefix: string) => {
  let n = 0;
  return () => `${prefix}${++n}`;
};

describe("持久快照名额与命名", () => {
  test("上限 24，剩余名额不低于 0", () => {
    expect(STAGE3D_MAX_SNAPSHOTS).toBe(24);
    expect(remainingSnapshotSlots([])).toBe(24);
    expect(remainingSnapshotSlots(fill(23))).toBe(1);
    expect(remainingSnapshotSlots(fill(24))).toBe(0);
    expect(remainingSnapshotSlots(fill(30))).toBe(0);
  });

  test("批量抓取前置校验：剩 1 个名额请求 2 张整批拒绝", () => {
    const snapshots = fill(23);
    const rejected = checkSnapshotQuota(snapshots, 2);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.message).toContain("还剩 1 个名额");
      expect(rejected.message).toContain("本次需要 2 个");
    }
    expect(checkSnapshotQuota(snapshots, 1)).toEqual({ ok: true });
  });

  test("名额已满：单张请求被拒绝并写明上限；0 张不涉及名额", () => {
    const rejected = checkSnapshotQuota(fill(24), 1);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.message).toContain("已达 24 个上限");
    expect(checkSnapshotQuota(fill(24), 0)).toEqual({ ok: true });
  });

  test("快照文案按机位名自动去重编号，不修改原列表", () => {
    expect(nextSnapshotLabel("机位1", [])).toBe("机位1 快照");
    expect(nextSnapshotLabel("机位1", [snapshot("a", "x", "机位1 快照")])).toBe("机位1 快照 2");
    expect(
      nextSnapshotLabel("机位1", [
        snapshot("a", "x", "机位1 快照"),
        snapshot("b", "y", "机位1 快照 2"),
      ]),
    ).toBe("机位1 快照 3");
    expect(nextSnapshotLabel("机位2", [snapshot("a", "x", "机位1 快照")])).toBe("机位2 快照");
  });
});

describe("发送快照到画布", () => {
  const send = (snapshots: Stage3DSnapshot[], nodes: FlowNode[] = [source]) =>
    buildSnapshotSendNodes({
      source,
      nodes,
      snapshots,
      assetUrls: { "asset-1": "https://cdn/1.jpg", "asset-2": "https://cdn/2.jpg" },
      newId: ids("n"),
      edgeId: ids("e"),
    });

  test("复用同一 assetId 建图片节点并建来源线，不新建素材", () => {
    const { nodes, edges } = send([
      snapshot("s1", "asset-1", "机位1 快照"),
      snapshot("s2", "asset-2", "机位1 快照 2"),
    ]);
    expect(nodes).toHaveLength(2);
    expect(nodes.map((node) => node.data.assetId)).toEqual(["asset-1", "asset-2"]);
    expect(nodes.map((node) => node.data.src)).toEqual(["https://cdn/1.jpg", "https://cdn/2.jpg"]);
    expect(nodes[0].data).toMatchObject({
      kind: "image",
      uploaded: true,
      mediaType: "image",
      mediaAspect: 1,
    });
    expect(edges).toHaveLength(2);
    expect(edges.map((edge) => [edge.source, edge.target])).toEqual([
      ["director", nodes[0].id],
      ["director", nodes[1].id],
    ]);
  });

  test("摆在导演台右侧且彼此不重叠，重复发送时自动编号", () => {
    const first = send([
      snapshot("s1", "asset-1", "机位1 快照"),
      snapshot("s2", "asset-2", "机位1 快照 2"),
    ]);
    for (const node of first.nodes) expect(node.position.x).toBeGreaterThan(576);
    expect(first.nodes[0].position).not.toEqual(first.nodes[1].position);

    const again = send(
      [snapshot("s3", "asset-1", "机位1 快照"), snapshot("s4", "asset-2", "机位1 快照 2")],
      [source, ...first.nodes],
    );
    expect(again.nodes.map((node) => node.data.label)).toEqual([
      "导演台1·机位1 快照 3",
      "导演台1·机位1 快照 2 2",
    ]);
  });

  test("没有选中快照时不产生节点或连线", () => {
    expect(send([])).toEqual({ nodes: [], edges: [] });
  });
});

describe("快照尺寸、完成状态与素材地址", () => {
  test("没有可用图片地址的快照不建节点，避免发出空 src 的图片节点", () => {
    const built = buildSnapshotSendNodes({
      source,
      nodes: [source],
      snapshots: [
        snapshot("s1", "missing", "机位1 快照"),
        snapshot("s2", "asset-ok", "机位1 快照 2"),
      ],
      assetUrls: { "asset-ok": "https://cdn/ok.jpg" },
      newId: ids("n"),
      edgeId: ids("e"),
    });
    expect(built.nodes).toHaveLength(1);
    expect(built.nodes[0].data.assetId).toBe("asset-ok");
    expect(built.nodes[0].data.src).toBe("https://cdn/ok.jpg");
    expect(built.edges).toHaveLength(1);
  });

  test("按真实素材画幅占位并写入 mediaAspect，竖版两张不会重叠", () => {
    const built = buildSnapshotSendNodes({
      source,
      nodes: [source],
      snapshots: [snapshot("s1", "portrait-1", "竖版 1"), snapshot("s2", "portrait-2", "竖版 2")],
      assetUrls: {
        "portrait-1": "https://cdn/1.jpg",
        "portrait-2": "https://cdn/2.jpg",
      },
      assetDimensions: {
        "portrait-1": { width: 720, height: 1280 },
        "portrait-2": { width: 720, height: 1280 },
      },
      newId: ids("n"),
      edgeId: ids("e"),
    });
    const aspect = 720 / 1280;
    expect(built.nodes).toHaveLength(2);
    for (const node of built.nodes) {
      expect(node.data.mediaAspect).toBeCloseTo(aspect, 6);
      expect(node.measured).toEqual(undefined);
    }
    const ys = built.nodes.map((node) => node.position.y);
    expect(Math.abs(ys[0] - ys[1])).toBeGreaterThanOrEqual(576);
  });

  test("已上传复用的快照节点直接标为完成，可加入资产库", () => {
    const built = buildSnapshotSendNodes({
      source,
      nodes: [source],
      snapshots: [snapshot("s1", "asset-1", "机位1 快照")],
      assetUrls: { "asset-1": "https://cdn/1.jpg" },
      assetDimensions: { "asset-1": { width: 1280, height: 720 } },
      newId: ids("n"),
      edgeId: ids("e"),
    });
    expect(built.nodes[0].data.status).toBe("done");
    expect(canAddToLibrary(built.nodes[0].data)).toBe(true);
    expect(built.nodes[0].data.mediaAspect).toBeCloseTo(1280 / 720, 6);
  });
});
