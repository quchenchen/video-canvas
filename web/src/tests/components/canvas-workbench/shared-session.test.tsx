import { expect, spyOn, test } from "bun:test";
import { StrictMode, useEffect } from "react";
import { useSharedCanvasSession } from "@/hooks/use-shared-canvas-session";
import { installDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";
import type { CanvasSession } from "@/components/canvas-workbench/canvas-session";

test("共享查看刷新返回实际结果，同一请求不重复提交，释放后丢弃在途响应", async () => {
  const dom = await installDom();
  const fixture = {
    id: "viewer",
    title: "共享画布",
    revision: 1,
    payload_json: { nodes: [], edges: [] },
  };
  const get = spyOn(service, "get").mockResolvedValue(fixture);
  let current: CanvasSession | null = null;
  function Viewer() {
    const { session } = useSharedCanvasSession("viewer", () => {});
    useEffect(() => {
      current = session;
    }, [session]);
    return <span>{session?.state.title}</span>;
  }
  try {
    const view = await dom.mount(
      <StrictMode>
        <Viewer />
      </StrictMode>,
    );
    try {
      expect(view.container.textContent).toBe("共享画布");
      const session = current as CanvasSession | null;
      if (!session) throw new Error("没有查看会话");
      get.mockRejectedValueOnce(new Error("离线"));
      await dom.act(async () => expect(await session.commands.retrySync()).toBe(false));
      expect((current as CanvasSession | null)?.state.saveStatus).toBe("error");

      const reply = Promise.withResolvers<typeof fixture>();
      get.mockReturnValue(reply.promise);
      const before = get.mock.calls.length;
      const first = session.commands.retrySync();
      const duplicate = session.commands.retrySync();
      expect(get.mock.calls.length).toBe(before + 1);
      session.dispose();
      expect(get.mock.calls.at(-1)?.[2]?.signal?.aborted).toBe(true);
      await dom.act(async () => {
        reply.resolve({ ...fixture, title: "旧请求不应更新", revision: 2 });
        expect(await Promise.all([first, duplicate])).toEqual([false, false]);
      });
      expect(view.container.textContent).toBe("共享画布");
    } finally {
      await view.unmount();
    }
  } finally {
    get.mockRestore();
    dom.restore();
  }
});
