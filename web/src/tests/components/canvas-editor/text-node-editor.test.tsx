import { expect, mock, test } from "bun:test";
import type { Editor } from "@tiptap/core";
import { useState } from "react";
import type { CanvasNode } from "@/types";
import { installDom } from "@/tests/helpers/dom";

test("文本节点卡片卸载后，弹窗保留草稿并按打开时的编辑来源提交", async () => {
  const dom = await installDom();
  const { ReactFlowProvider, useStoreApi } = await import("@xyflow/react");
  const { NodeExtensionsProvider } = await import("@/components/canvas-editor/extensions");
  const { TextCanvasNode } = await import("@/components/canvas-editor/text-node");
  const { TextNodeEditor } = await import("@/components/canvas-editor/text-node-editor");
  const node: CanvasNode = {
    id: "script",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "script", label: "正文", text: "共同起点" },
  };
  const finish = mock((_value: string) => {});
  function Scene() {
    const [visible, setVisible] = useState(true);
    const [opened, setOpened] = useState(false);
    const store = useStoreApi<CanvasNode>();
    const receive = () => {
      store.getState().setNodes([
        {
          ...node,
          position: { x: 8000, y: 9000 },
          data: { ...node.data, label: "远端标题", text: "远端正文" },
        },
      ]);
      setVisible(false);
    };
    return (
      <NodeExtensionsProvider value={{ openTextEditor: () => setOpened(true) }}>
        {visible && <TextCanvasNode id={node.id} data={node.data} />}
        <button type="button" onClick={receive} data-receive />
        {opened && (
          <TextNodeEditor
            draft={{ id: node.id, title: "正文", text: "共同起点", editable: true, finish }}
            editable
            close={() => setOpened(false)}
          />
        )}
      </NodeExtensionsProvider>
    );
  }
  const view = await dom.mount(
    <ReactFlowProvider initialNodes={[node]}>
      <Scene />
    </ReactFlowProvider>,
  );
  try {
    await dom.act(async () => {
      view.container
        .querySelector('[title="双击编辑"]')
        ?.dispatchEvent(new dom.win.MouseEvent("dblclick", { bubbles: true }));
    });
    const selector = '[aria-label="文本内容"]';
    const field = dom.win.document.querySelector(selector) as HTMLElement & { editor: Editor };
    await dom.act(async () => {
      field.editor.commands.setContent("正在编辑的正文");
    });
    await dom.click(view.container.querySelector("[data-receive]"));
    expect(view.container.querySelector('[title="双击编辑"]')).toBeNull();
    expect(dom.win.document.querySelector(selector)).toBe(field);
    expect(field.textContent).toBe("正在编辑的正文");
    expect(dom.win.document.querySelector('[role="dialog"]')?.textContent).toContain("远端标题");
    await dom.click(dom.win.document.querySelector('[data-slot="dialog-close"]'));
    expect(finish).toHaveBeenCalledWith("正在编辑的正文");
  } finally {
    await view.unmount();
    await dom.flush(15);
    dom.restore();
  }
});
