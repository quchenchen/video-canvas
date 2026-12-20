import type { CanvasNode, Graph } from "../types.ts";
function canvasPosition(node: CanvasNode | undefined) {
  return { x: node?.position?.x ?? 0, y: node?.position?.y ?? 0 };
}

const NODE_SHORT_SIDE = 324;
const GROUP_MIN_W = 200;
const GROUP_MIN_H = 140;
const DEFAULT_ASPECT = 16 / 9;

function parseAspectRatio(value: unknown): number {
  if (typeof value !== "string") return 0;
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match) return 0;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height
    : 0;
}

/** 普通节点的画幅比例，规则与 canvasgraph/layout.go 的 nodeAspect 一致。 */
function nodeAspectOf(node: CanvasNode): number {
  const data = node.data ?? {};
  if (data.kind === "audio") return 1;
  const media = data.mediaAspect;
  if (
    typeof media === "number" &&
    Number.isFinite(324 * media) &&
    media > 0 &&
    Number.isFinite(324 / media)
  )
    return media;
  const params = data.params;
  if (params && typeof params === "object") {
    for (const key of ["aspect_ratio", "ratio"]) {
      const ratio = parseAspectRatio((params as Record<string, unknown>)[key]);
      if (ratio > 0 && Number.isFinite(324 * ratio) && Number.isFinite(324 / ratio)) return ratio;
    }
  }
  return DEFAULT_ASPECT;
}

/** 节点预测尺寸：组取实际宽高（不小于最小尺寸），普通节点按短边 324 + 画幅计算，与 Go 布局一致。 */
function nodeSizeOf(node: CanvasNode): { width: number; height: number } {
  if (node.type === "group") {
    const width = typeof node.width === "number" && Number.isFinite(node.width) ? node.width : 0;
    const height =
      typeof node.height === "number" && Number.isFinite(node.height) ? node.height : 0;
    return { width: Math.max(GROUP_MIN_W, width), height: Math.max(GROUP_MIN_H, height) };
  }
  const ratio = nodeAspectOf(node);
  return ratio >= 1
    ? { width: Math.round(NODE_SHORT_SIDE * ratio), height: NODE_SHORT_SIDE }
    : { width: NODE_SHORT_SIDE, height: Math.round(NODE_SHORT_SIDE / ratio) };
}

export function personalDuplicatePosition(graph: Graph, source: CanvasNode) {
  const nodes = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  const bounds = (node: CanvasNode) => {
    const origin = canvasPosition(node);
    const parent = canvasPosition(
      typeof node.parentId === "string" ? nodes.get(node.parentId) : undefined,
    );
    const fallback = nodeSizeOf(node);
    const width =
      typeof node.width === "number" && Number.isFinite(node.width) && node.width > 0
        ? node.width
        : fallback.width;
    const height =
      typeof node.height === "number" && Number.isFinite(node.height) && node.height > 0
        ? node.height
        : fallback.height;
    return { x: origin.x + parent.x, y: origin.y + parent.y, width, height };
  };
  const origin = bounds(source);
  const taken = Array.from(nodes.values(), bounds);
  for (let index = 0; index <= 200; index++) {
    const x = origin.x + ((index % 4) + 1) * (origin.width + 40);
    const y = origin.y + Math.floor(index / 4) * (origin.height + 40);
    if (
      !taken.some(
        (node) =>
          x < node.x + node.width + 40 &&
          node.x < x + origin.width + 40 &&
          y < node.y + node.height + 40 &&
          node.y < y + origin.height + 40,
      )
    ) {
      return { x, y };
    }
  }
  return { x: Math.max(...taken.map((n) => n.x + n.width)) + 40, y: origin.y };
}
