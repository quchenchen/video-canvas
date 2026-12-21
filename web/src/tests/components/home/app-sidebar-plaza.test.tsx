import { expect, spyOn, test } from "bun:test";
import { MemoryRouter, useLocation } from "react-router";

import { installStaticMotionDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

test("侧栏小镜紧随创作，技能广场排在营销工作室后，两个入口独立跳转", async () => {
  const dom = await installStaticMotionDom();
  const { AppSidebar } = await import("@/components/home/app-sidebar");
  const { DialogHost } = await import("@/components/dialog-host");
  const { SidebarProvider } = await import("@/components/ui/sidebar");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { useConversationsStore } = await import("@/store/conversations");
  const { useTasksStore } = await import("@/store/tasks");
  const beforeTasks = useTasksStore.getState().tasks;
  const beforeConversations = useConversationsStore.getState();
  const get = spyOn(service, "get").mockImplementation((async (url: string) => {
    if (url === "/canvas") return { list: [], total: 0, page: 1, page_size: 6 };
    if (url === "/conversations") return [];
    return null;
  }) as never);
  // 侧栏会读取任务快照，独立模拟一个没有任务的首页。
  useTasksStore.setState({ tasks: {} });
  let view;
  try {
    view = await dom.mount(
      <MemoryRouter initialEntries={["/"]}>
        <LocationProbe />
        <TooltipProvider>
          <SidebarProvider>
            <AppSidebar />
          </SidebarProvider>
        </TooltipProvider>
        <DialogHost />
      </MemoryRouter>,
    );
    await dom.flush();
    expect(view.container.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const entry = view.container.querySelector('a[href="/skills"]');
    expect(entry?.textContent).toContain("技能广场");
    const menu = entry?.closest('[data-slot="sidebar-menu"]');
    expect(
      Array.from(menu?.querySelectorAll("a") ?? [], (link) => link.getAttribute("href")),
    ).toEqual(["/", "/assistant", "/assets", "/drama", "/marketing", "/skills"]);
    await dom.click(entry);
    await dom.flush();
    expect(view.container.querySelector('[data-testid="location"]')?.textContent).toBe("/skills");
    expect(dom.win.document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(get.mock.calls.some(([url]) => url === "/agent/skills")).toBe(false);
    const assistant = view.container.querySelector('a[href="/assistant"]');
    expect(assistant?.textContent?.trim()).toBe("小镜");
    await dom.click(assistant);
    expect(view.container.querySelector('[data-testid="location"]')?.textContent).toBe(
      "/assistant",
    );
  } finally {
    await view?.unmount();
    useTasksStore.setState({ tasks: beforeTasks });
    useConversationsStore.setState(beforeConversations, true);
    get.mockRestore();
    dom.restore();
  }
}, 20000);
