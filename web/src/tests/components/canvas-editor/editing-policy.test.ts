import { expect, test } from "bun:test";
import { canvasEditingPolicy } from "@/components/canvas-editor/editing-policy";
import type { EdgeChange, NodeChange } from "@xyflow/react";
import type { CanvasEdge, FlowNode } from "@/types";

test("只读图谱保留本地选择和测量，拒绝真实的尺寸、位置和结构变更", () => {
  const nodeChanges: NodeChange<FlowNode>[] = [
    { type: "select", id: "node", selected: true },
    { type: "dimensions", id: "node", dimensions: { width: 20, height: 30 } },
    { type: "dimensions", id: "node", setAttributes: true, dimensions: { width: 35, height: 40 } },
    { type: "position", id: "node", position: { x: 35, y: 40 } },
    { type: "remove", id: "node" },
  ];
  const edgeChanges: EdgeChange<CanvasEdge>[] = [
    { type: "select", id: "edge", selected: true },
    { type: "remove", id: "edge" },
  ];
  expect(canvasEditingPolicy("readonly").nodes(nodeChanges)).toEqual(nodeChanges.slice(0, 2));
  expect(canvasEditingPolicy("readonly").edges(edgeChanges)).toEqual(edgeChanges.slice(0, 1));
  for (const policy of ["local-only", "editable"] as const) {
    expect(canvasEditingPolicy(policy).nodes(nodeChanges)).toBe(nodeChanges);
    expect(canvasEditingPolicy(policy).edges(edgeChanges)).toBe(edgeChanges);
  }
});
