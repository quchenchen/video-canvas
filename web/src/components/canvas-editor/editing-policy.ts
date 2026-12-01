import type { EdgeChange, NodeChange } from "@xyflow/react";
import type { CanvasEdge, FlowNode } from "@/types";
import type { CanvasGraphPolicy } from "./graph-adapter";

type EditorPolicy = {
  editable: boolean;
  nodes: (changes: NodeChange<FlowNode>[]) => NodeChange<FlowNode>[];
  edges: (changes: EdgeChange<CanvasEdge>[]) => EdgeChange<CanvasEdge>[];
};

const writable: EditorPolicy = {
  editable: true,
  nodes: (changes) => changes,
  edges: (changes) => changes,
};

const readonly: EditorPolicy = {
  editable: false,
  nodes: (changes) =>
    changes.filter(
      (change) =>
        change.type === "select" || (change.type === "dimensions" && !change.setAttributes),
    ),
  edges: (changes) => changes.filter((change) => change.type === "select"),
};

export function canvasEditingPolicy(policy: CanvasGraphPolicy): EditorPolicy {
  return policy === "readonly" ? readonly : writable;
}
