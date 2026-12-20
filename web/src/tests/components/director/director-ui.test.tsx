import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ReactFlowProvider } from "@xyflow/react";

import { DirectorExportDialog } from "@/components/director/director-export-dialog";
import { TimelineOverlay } from "@/components/director/timeline-overlay";
import { useDirectorStore } from "@/store/director";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import { createDefaultScene } from "@/utils/director/scene";

let dom: DomEnv;

beforeEach(async () => {
  dom = await installStaticMotionDom();
  useDirectorStore.getState().reset();
});

afterEach(() => {
  useDirectorStore.getState().reset();
  dom?.restore();
});

describe("导出弹窗短屏布局", () => {
  test("限高、内容区独立滚动，底部操作按钮留在滚动区外", async () => {
    useDirectorStore.getState().open("director-node", createDefaultScene());
    const view = await dom.mount(
      <ReactFlowProvider>
        <DirectorExportDialog nodeId="director-node" onClose={() => {}} onBackToCanvas={() => {}} />
      </ReactFlowProvider>,
    );
    try {
      const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.className).toContain("max-h-");
      expect(dialog.className).toContain("flex-col");
      const scroller = [...dialog.children].find(
        (element) =>
          element.className.includes("overflow-y-auto") &&
          element.className.includes("min-h-0") &&
          element.className.includes("flex-1"),
      ) as HTMLElement | undefined;
      expect(scroller).toBeDefined();
      expect(scroller?.textContent).toContain("机位");
      const cancel = [...dialog.querySelectorAll("button")].find(
        (button) => button.textContent === "取消",
      );
      expect(cancel).toBeDefined();
      expect(scroller?.contains(cancel!)).toBe(false);
      const actions = cancel?.parentElement as HTMLElement;
      expect(actions.className).toContain("shrink-0");
      expect(scroller?.parentElement).toBe(dialog);
    } finally {
      await view.unmount();
    }
  });
});

describe("紧凑/极短屏时间轴浮层", () => {
  test("浮层内部有关闭入口且层级低于导出弹窗（z-30）", async () => {
    useDirectorStore.getState().open("director-node", createDefaultScene());
    let closed = 0;
    const view = await dom.mount(<TimelineOverlay onClose={() => closed++} />);
    try {
      const overlay = view.container.querySelector("[data-director-overlay]") as HTMLElement;
      expect(overlay).not.toBeNull();
      expect(overlay.className).toContain("z-20");
      expect(overlay.className).not.toContain("z-30");
      const close = view.container.querySelector('button[aria-label="关闭时间轴浮层"]');
      expect(close).not.toBeNull();
      await dom.click(close);
      expect(closed).toBe(1);
      await dom.act(async () => {
        close?.dispatchEvent(
          new dom.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(closed).toBe(2);
    } finally {
      await view.unmount();
    }
  });
});
