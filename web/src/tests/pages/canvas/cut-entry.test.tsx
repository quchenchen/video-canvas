import { expect, test } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { CanvasReadOnlyProvider } from "@/utils/canvas/read-only";

test("纯音频草稿从节点直接进入时间线，返回后显示原时长", async () => {
  const dom = await installDom();
  const previousRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
  Object.defineProperty(globalThis, "DOMRect", { value: dom.win.DOMRect, configurable: true });
  dom.win.HTMLMediaElement.prototype.pause = () => {};
  dom.win.HTMLMediaElement.prototype.load = () => {};
  try {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { CutCanvasNode } = await import("@/components/canvas-editor/cut-node");
    const { emptyTimeline, textClip } = await import("@/components/timeline-editor/model");
    const timeline = emptyTimeline();
    timeline.tracks[3].clips = [{ ...textClip(0), type: "audio", outMs: 18000, text: null }];
    const view = await dom.mount(
      <ReactFlowProvider>
        <CanvasReadOnlyProvider value>
          <CutCanvasNode id="cut1" data={{ kind: "cut", label: "声音剪辑", timeline }} />
        </CanvasReadOnlyProvider>
      </ReactFlowProvider>,
    );
    try {
      expect(view.container.textContent).toContain("纯音频");
      expect(view.container.textContent).toContain("1 个片段 · 00:18");
      const enter = view.container.querySelector("button");
      expect(enter?.textContent).toBe("进入剪辑台");
      expect(enter?.querySelector("svg")).toBeNull();
      await dom.click(enter);
      const body = dom.win.document.body;
      const deadline = Date.now() + 3000;
      while (!body.textContent.includes("已连接素材") && Date.now() < deadline) await dom.flush(25);
      expect(body.querySelector("[data-cut-editor]")?.textContent).toContain("已连接素材");
      await dom.click(
        [...body.querySelectorAll("button")].find((b) => b.textContent === "返回画布"),
      );
      const closeDeadline = Date.now() + 3000;
      while (body.querySelector("[data-cut-editor]") && Date.now() < closeDeadline)
        await dom.flush(25);
      expect(body.querySelector("[data-cut-editor]")).toBeNull();
      expect(view.container.textContent).toContain("1 个片段 · 00:18");
    } finally {
      await view.unmount();
    }
  } finally {
    if (previousRect) Object.defineProperty(globalThis, "DOMRect", previousRect);
    else Reflect.deleteProperty(globalThis, "DOMRect");
    dom.restore();
  }
});
