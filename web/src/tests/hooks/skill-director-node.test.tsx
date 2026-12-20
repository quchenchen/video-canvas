import { expect, test } from "bun:test";
import { useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { useCanvasMenu } from "@/hooks/use-canvas-menu";
import type { CanvasNode } from "@/types";

function CreationProbe() {
  const [nodes, setNodes] = useState<CanvasNode[]>([
    {
      id: "existing",
      type: "canvas",
      data: { kind: "script", label: "原文", text: "旧剧本" },
      position: { x: 75, y: 85 },
    },
  ]);
  const { addNodeAt } = useCanvasMenu({ setNodes, setEdges: () => {} });
  return (
    <>
      <button
        type="button"
        onClick={() => {
          addNodeAt("director", { x: 300, y: 500 }, undefined, "director-abc-42");
          addNodeAt("director", { x: 300, y: 500 }, undefined, "director-abc-42");
        }}
      >
        加入导演台
      </button>
      <output>{JSON.stringify(nodes)}</output>
    </>
  );
}
test("广场在现有画布添加首个导演台，经菜单写入指定编号、场景，快速重放保留原文且只添加一次", async () => {
  const dom = await installStaticMotionDom();
  const view = await dom.mount(
    <ReactFlowProvider>
      <CreationProbe />
    </ReactFlowProvider>,
  );
  try {
    await dom.click(view.container.querySelector("button"));
    await dom.click(view.container.querySelector("button"));
    const nodes = JSON.parse(view.container.querySelector("output")!.textContent!) as CanvasNode[];
    expect(nodes).toHaveLength(2);
    expect(nodes[0].data.text).toBe("旧剧本");
    expect(nodes[1].id).toBe("director-abc-42");
    expect(nodes[1].position).toEqual({ x: 300, y: 500 });
    expect(nodes[1].data.scene?.cameras).toHaveLength(1);
    expect(nodes[1].data.scene?.characters).toHaveLength(1);
  } finally {
    await view.unmount();
    dom.restore();
  }
}, 20000);
