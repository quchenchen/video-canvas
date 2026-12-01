import { expect, test } from "bun:test";
import type { FlowNode } from "@/types";
import {
  serializeGraph,
  deserializeGraph,
  agentPatchMerge,
} from "@/utils/canvas/canvas-persistence";
import { applyChanges } from "@/utils/canvas/graph-changes";
import { restoreNodes } from "@/utils/canvas/history";
import { isLooseDramaNode, dramaLayoutInput } from "@/utils/drama/layout";

test("整理旧项目保存可改名的组和成员关系，一步撤销保留媒体", () => {
  const position = { x: 13, y: 27 };
  const nodes: FlowNode[] = [
    {
      id: "a",
      type: "canvas",
      position,
      data: {
        kind: "image",
        label: "手提箱",
        src: "/files/a",
        drama: { type: "prop", episodes: [] },
      },
    },
  ];
  expect(isLooseDramaNode(nodes[0])).toBe(true);
  const after = applyChanges(
    { nodes, edges: [] },
    [
      {
        kind: "node",
        op: "create",
        id: "g",
        after: {
          id: "g",
          type: "group",
          position,
          width: 700,
          height: 500,
          "data.label": "拍摄道具",
          "data.dramaGroup": "prop",
        },
      },
      {
        kind: "node",
        op: "update",
        id: "a",
        after: { parentId: "g", position: { x: 48, y: 72 }, "data.dramaLayoutGroup": "g" },
      },
    ],
    { ...agentPatchMerge, guard: false },
  ).nodes;
  const stored = serializeGraph(after, [], { x: 0, y: 0, zoom: 1 });
  const loaded = deserializeGraph(stored).nodes;
  expect(loaded[0].data.dramaGroup).toBe("prop");
  expect(loaded[1].parentId).toBe("g");
  expect(isLooseDramaNode(loaded[1])).toBe(false);
  expect(dramaLayoutInput(loaded)[1].data).not.toHaveProperty("src");
  expect(dramaLayoutInput(loaded)[1].data.dramaLayoutGroup).toBe("g");
  const restored = restoreNodes(nodes, loaded);
  expect(restored).toHaveLength(1);
  expect(restored[0].parentId).toBeUndefined();
  expect(restored[0].position).toEqual(position);
  expect(restored[0].data.src).toBe("/files/a");
});
