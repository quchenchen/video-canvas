import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { CanvasTaskRow, CanvasTasksAdapter } from "@/components/canvas-workbench/task-history";
import { holdExitAnimations, installDom, type DomEnv } from "@/tests/helpers/dom";

/**
 * 任务历史侧栏的开关：关闭时内容不先卸载，退出动画能完整播放。
 */

let dom: DomEnv;
const emptyTasks = {
  list: async () => [],
  refresh: async () => {},
  canShowDetails: false,
};
beforeAll(async () => {
  dom = await installDom();
}, 60_000);
afterAll(() => dom?.restore());

describe("任务历史侧栏", () => {
  test("切换会话后丢弃旧适配器的晚到结果和订阅", async () => {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { useState } = await import("react");
    const { CanvasTaskHistory } = await import("@/components/canvas-workbench/task-history");
    let resolveOld!: (rows: CanvasTaskRow[]) => void;
    let oldSignal: AbortSignal | undefined;
    let oldUnsubscribed = false;
    const old: CanvasTasksAdapter = {
      ...emptyTasks,
      list: (signal) => {
        oldSignal = signal;
        return new Promise((resolve) => (resolveOld = resolve));
      },
      subscribe: () => () => {
        oldUnsubscribed = true;
      },
    };
    const current: CanvasTasksAdapter = {
      ...emptyTasks,
      list: async () => [
        {
          key: "current",
          nodeId: "n1",
          kind: "image",
          status: "succeeded" as const,
          timestamp: "2026-01-01T00:00:00Z",
          detail: "当前会话",
        },
      ],
    };
    const Host = () => {
      const [adapter, setAdapter] = useState(old);
      return (
        <ReactFlowProvider>
          <button type="button" onClick={() => setAdapter(current)}>
            切换
          </button>
          <CanvasTaskHistory open onOpenChange={() => {}} adapter={adapter} />
        </ReactFlowProvider>
      );
    };
    const mounted = await dom.mount(<Host />);
    try {
      await dom.click(mounted.container.querySelector("button"));
      await dom.flush();
      expect(dom.win.document.body.textContent).toContain("当前会话");
      resolveOld([{ ...(await current.list())[0], detail: "旧会话" }]);
      await dom.flush();
      expect(dom.win.document.body.textContent).toContain("当前会话");
      expect(dom.win.document.body.textContent).not.toContain("旧会话");
      expect(oldUnsubscribed).toBe(true);
      expect(oldSignal?.aborted).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });

  test("关闭时内容不先卸载：退出动画期间侧栏里仍是原来的列表", async () => {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { useState } = await import("react");
    const { CanvasTaskHistory } = await import("@/components/canvas-workbench/task-history");
    const Host = () => {
      const [open, setOpen] = useState(true);
      return (
        <ReactFlowProvider>
          <button type="button" onClick={() => setOpen(false)}>
            收起
          </button>
          <CanvasTaskHistory open={open} onOpenChange={setOpen} adapter={emptyTasks} />
        </ReactFlowProvider>
      );
    };
    const release = holdExitAnimations(dom);
    try {
      const m = await dom.mount(<Host />);
      const body = dom.win.document.body;
      expect(body.textContent).toContain("这张画布还没有生成过内容");
      await dom.click(
        [...m.container.querySelectorAll("button")].find((b) => b.textContent === "收起"),
      );
      const popup = body.querySelector('[data-slot="sheet-content"]');
      expect(popup?.classList.contains("bg-chrome")).toBe(true);
      expect(popup?.hasAttribute("data-ending-style")).toBe(true);
      expect(popup?.textContent).toContain("这张画布还没有生成过内容");
      await m.unmount();
    } finally {
      release();
    }
  });

  test("协作适配器不展示积分，关闭时取消在途任务请求", async () => {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { CanvasTaskHistory } = await import("@/components/canvas-workbench/task-history");
    let request: AbortSignal | undefined;
    const adapter = {
      ...emptyTasks,
      list: async (signal?: AbortSignal) => {
        request = signal;
        return [
          {
            key: "image:1",
            nodeId: "n1",
            kind: "image",
            status: "succeeded",
            timestamp: "2026-01-01T00:00:00Z",
            detail: "协作者",
            credits: 321,
          },
        ];
      },
    };
    const mounted = await dom.mount(
      <ReactFlowProvider>
        <CanvasTaskHistory open onOpenChange={() => {}} adapter={adapter} />
      </ReactFlowProvider>,
    );
    try {
      expect(dom.win.document.body.textContent).toContain("协作者");
      expect(dom.win.document.body.textContent).not.toContain("321");
      expect(request?.aborted).toBe(false);
    } finally {
      await mounted.unmount();
    }
    expect(request?.aborted).toBe(true);
  });
});
