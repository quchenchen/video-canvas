import { expect, spyOn, test } from "bun:test";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { mockAgentApi } from "@/tests/helpers/agent-api";
import { setToken } from "@/utils/storage/token";
import type { AgentSessionDto, StartAgentRunReq } from "@/api/agent/type";

const skill = { name: "character-casting-turnaround", title: "角色定妆" };
const makeSession = (mode: AgentSessionDto["mode"], id: string): AgentSessionDto => ({
  id,
  mode,
  title: id,
  canvas_id: "0",
  model_key: "m1",
  last_seq: 0,
  created_at: "",
  updated_at: "",
});

test("小镜使用独立会话接口，不能混入后台助手的列表或标题事件", async () => {
  const dom = await installStaticMotionDom();
  const { default: service } = await import("@/utils/requests/service");
  const { listPersonalSessions, createPersonalSession } = await import("@/api/agent");
  const { useAgentStore, PERSONAL_SESSION_SCOPE } = await import("@/store/agent");
  const apiGet = spyOn(service, "get").mockResolvedValue(null);
  const apiPost = spyOn(service, "post").mockResolvedValue(makeSession("personal", "p"));
  const before = useAgentStore.getState();
  try {
    expect(await listPersonalSessions()).toEqual([]);
    expect(apiGet).toHaveBeenCalledWith("/agent/personal/sessions", undefined, { silent: true });
    const session = await createPersonalSession({ model_key: "m1" });
    expect(apiPost).toHaveBeenCalledWith("/agent/personal/sessions", {
      model_key: "m1",
      mode: "personal",
    });
    before.upsertSession(makeSession("admin", "a"));
    before.upsertSession(session);
    before.handleEvent({
      type: "session.titled",
      session_id: "p",
      canvas_id: "0",
      seq: 1,
      data: { title: "设定表" },
    } as never);
    expect(useAgentStore.getState().sessionsByCanvas[PERSONAL_SESSION_SCOPE]?.[0]?.title).toBe(
      "设定表",
    );
    expect(useAgentStore.getState().sessionsByCanvas["0"]?.[0]?.title).toBe("a");
  } finally {
    apiGet.mockRestore();
    apiPost.mockRestore();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);

test("带着技能进入小镜时只预填新对话，不向历史会话插话；发送后保留新草稿", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { deliverSkillTo } = await import("@/store/skill-mount");
  const { useAgentStore } = await import("@/store/agent");
  const { useCreditsStore } = await import("@/store/credits");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  setToken("x." + btoa('{"user_id":47}') + ".x", 0);
  const before = useAgentStore.getState();
  const priorCredits = useCreditsStore.getState();
  useCreditsStore.setState({ refresh: async () => {} });
  const starts: Array<{ id: string; req: StartAgentRunReq }> = [];
  let unblock: () => void = () => {};
  const untilResponse = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let created = 0;
  let canvasCalls = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m1", vision: true, context_window: 4096, name: "模型" }],
    listPersonalSessions: async () => [makeSession("personal", "existing")],
    createPersonalSession: async () => {
      created++;
      return makeSession("personal", "new");
    },
    listAgentSessions: async () => {
      canvasCalls++;
      return [];
    },
    startAgentRun: async (id: string, req: StartAgentRunReq) => {
      starts.push({ id, req });
      await untilResponse;
      return { id: "r1", session_id: "new", status: "running" };
    },
  });
  try {
    deliverSkillTo("personal", { skills: [skill, skill], text: "守塔人" });
    const root = await dom.mount(
      <MemoryRouter>
        <TooltipProvider>
          <Assistant />
        </TooltipProvider>
      </MemoryRouter>,
    );
    try {
      await dom.flush();
      expect(root.container.querySelector('[role="region"][aria-label="小镜"]')).toBeTruthy();
      const editor = root.container.querySelector<HTMLElement>('[aria-label="给 Agent 的消息"]')!;
      expect(editor.textContent?.match(/角色定妆/g)).toHaveLength(1);
      expect(editor.textContent).toContain("守塔人");
      expect(created).toBe(0);
      expect(canvasCalls).toBe(0);
      await dom.click(root.container.querySelector('[aria-label="发送"]'));
      expect(starts[0]?.id).toBe("new");
      expect(starts[0]?.req.mode).toBe("personal");
      expect(starts[0]?.req.message).toContain("@[角色定妆](skill:character-casting-turnaround)");
      expect(starts[0]?.req.selection).toBeUndefined();
      const tiptap = (
        editor as unknown as { editor: { commands: { insertContent: (s: string) => void } } }
      ).editor;
      await dom.act(async () => {
        tiptap.commands.insertContent("下一条");
        unblock();
      });
      await dom.flush();
      expect(editor.textContent).toContain("下一条");
    } finally {
      unblock();
      await root.unmount();
      await dom.flush(10);
    }
  } finally {
    restore();
    useAgentStore.setState(before, true);
    useCreditsStore.setState(priorCredits, true);
    dom.restore();
  }
}, 20000);

test("模型请求失败可重试，空目录可单独生图，切换画布只带入本次草稿并保留返回位置", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter, Routes, Route, useNavigate } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { deliverSkillTo, readSkillDelivery } = await import("@/store/skill-mount");
  const { stagedSkillDestination, clearSkillDestination } =
    await import("@/store/skill-destination");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  setToken("x." + btoa('{"user_id":46}') + ".x", 0);
  let attempt = 0;
  let sessionsAttempts = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => {
      attempt++;
      if (attempt === 1) throw new Error("offline");
      if (attempt === 2) return [];
      return [{ key: "m", name: "m", vision: false, context_window: 8192 }];
    },
    listPersonalSessions: async () => {
      sessionsAttempts++;
      if (sessionsAttempts === 1) throw new Error("offline");
      return [];
    },
  });
  function Back() {
    const navigate = useNavigate();
    return <button onClick={() => void navigate(-1)}>取消选择</button>;
  }
  try {
    deliverSkillTo("personal", { skills: [skill] });
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/assistant"]}>
        <TooltipProvider>
          <Routes>
            <Route path="/assistant" element={<Assistant />} />
            <Route path="/skills/choose-canvas" element={<Back />} />
            <Route path="/skills/image/costume-plate" element={<Back />} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>,
    );
    const button = (label: string) =>
      [...view.container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes(label),
      );
    const editor = () => view.container.querySelector('[aria-label="给 Agent 的消息"]')!;
    try {
      await dom.flush();
      expect(view.container.textContent).toContain("小镜模型加载失败");
      expect(view.container.textContent).not.toContain("暂时没有可用");
      expect(readSkillDelivery("personal")).toBeTruthy();
      await dom.click(button("重试"));
      expect(view.container.textContent).toContain("暂时没有可用");
      expect(button("只生成三视图")).toBeTruthy();
      expect(readSkillDelivery("personal")).toBeTruthy();
      await dom.click(button("重试"));
      await dom.flush();
      expect(readSkillDelivery("personal")).toBeTruthy();
      expect(view.container.textContent).toContain("对话加载失败");
      await dom.click(button("重试"));
      await dom.flush();
      expect(readSkillDelivery("personal")).toBeNull();
      expect(editor().textContent).toContain("角色定妆");
      await dom.click(button("试用示例"));
      expect(editor().textContent).toContain("守塔人");
      await dom.click(button("在画布中继续"));
      expect(stagedSkillDestination()?.skills).toEqual([skill]);
      expect(stagedSkillDestination()?.text).toContain("守塔人");
      expect(stagedSkillDestination()?.text).not.toContain("](skill:");
      await dom.click(button("取消选择"));
      await dom.flush();
      expect(editor().textContent).toContain("守塔人");
      expect(editor().textContent?.match(/角色定妆/g)).toHaveLength(1);
      await dom.click(button("只生成三视图"));
      expect(stagedSkillDestination("image")?.text).toBeUndefined();
      await dom.click(button("取消选择"));
      await dom.flush();
      // Tiptap 在下一帧恢复光标。等它完成后再模拟用户选中文字。
      await dom.act(async () => {
        await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
      });
      const textNode = Array.from(editor().querySelectorAll("p"))
        .flatMap((p) => Array.from(p.childNodes))
        .find((n) => n.nodeType === 3 && n.textContent?.includes("守塔人"))!;
      const index = textNode.textContent!.indexOf("守塔人");
      const range = dom.win.document.createRange();
      range.setStart(textNode, index);
      range.setEnd(textNode, index + 3);
      dom.win.getSelection()!.removeAllRanges();
      dom.win.getSelection()!.addRange(range);
      await dom.act(async () => {
        dom.win.document.dispatchEvent(new dom.win.Event("selectionchange"));
      });
      expect(view.container.textContent).toContain("带入选文「守塔人」");
      await dom.click(button("只生成三视图"));
      expect(stagedSkillDestination("image")?.text).toBe("守塔人");
      await dom.click(button("取消选择"));
      await dom.flush();
      await dom.click(view.container.querySelector('[aria-label="移除角色定妆"]'));
      expect(editor().textContent).not.toContain("角色定妆");
      expect(editor().textContent).toContain("守塔人");
      expect(button("在画布中继续")).toBeUndefined();
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    clearSkillDestination(stagedSkillDestination("image"));
    clearSkillDestination(stagedSkillDestination());
    restore();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);

test("小镜还原工具记录和结论卡不暴露画布跳转，侧栏往返保留未发送草稿", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter, Routes, Route, Link } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  setToken("x." + btoa('{"user_id":102}') + ".x", 0);
  const events = [
    ["message.user", { text: "整理设定" }],
    ["tool.start", { id: "read", name: "skill_read" }],
    ["tool.end", { id: "read", name: "skill_read", summary: "已读取角色设定" }],
    [
      "card.shown",
      {
        id: "c",
        card: {
          kind: "summary",
          title: "人物小传",
          rows: [{ label: "角色", value: "女守塔人", ref: { type: "node", key: "n1" } }],
        },
      },
    ],
    ["message.done", { text: "这是整理后的角色小传。" }],
  ].map(([type, data], index) => ({
    type,
    data,
    session_id: "created",
    canvas_id: "0",
    run_id: "r1",
    seq: index + 1,
    created_at: new Date(index * 1000).toISOString(),
  }));
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "m", vision: false, context_window: 8192 }],
    listPersonalSessions: async () => [makeSession("personal", "created")],
    getAgentHistory: async () => ({ events, has_more: false }),
  });
  try {
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/assistant"]}>
        <TooltipProvider>
          <Routes>
            <Route
              path="/assistant"
              element={
                <>
                  <Link to="/skills">技能广场</Link>
                  <Assistant />
                </>
              }
            />
            <Route path="/skills" element={<Link to="/assistant">小镜</Link>} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>,
    );
    try {
      await dom.flush();
      expect(view.container.textContent).toContain("女守塔人");
      expect(
        [...view.container.querySelectorAll("button")].some(
          (item) => item.textContent === "女守塔人",
        ),
      ).toBe(false);
      const editor = () => view.container.querySelector('[aria-label="给 Agent 的消息"]')!;
      await dom.act(async () => {
        (
          editor() as unknown as { editor: { commands: { insertContent: (s: string) => void } } }
        ).editor.commands.insertContent("继续整理服装细节");
      });
      await dom.click(view.container.querySelector('a[href="/skills"]'));
      expect(editor()).toBeNull();
      await dom.click(view.container.querySelector('a[href="/assistant"]'));
      await dom.flush();
      expect(editor().textContent).toContain("继续整理服装细节");
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    restore();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);

test("独立对话接口未部署、服务不可用、登录失效和网络问题分别说明，重试不丢已输入的文字和技能", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { ApiError } = await import("@/utils/requests/request");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { deliverSkillTo, readSkillDelivery, acknowledgeSkillDelivery } =
    await import("@/store/skill-mount");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  setToken("x." + btoa('{"user_id":139}') + ".x", 0);
  const codes = [
    [404, "HTTP_404", "同步升级 Go 后端和 Agent 服务"],
    [503, 60005, "小镜服务暂不可用"],
    [401, 10006, "重新登录"],
    [403, 10004, "当前账号无权使用小镜的独立对话"],
    [0, "NETWORK_ERROR", "无法连接到小镜"],
    [0, "TIMEOUT", "小镜请求超时"],
  ] as const;
  let loads = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "模型", vision: true, context_window: 4000 }],
    listPersonalSessions: async () => {
      const issue = codes[loads++];
      if (issue) throw new ApiError("internal error for upstream", issue[1], issue[0]);
      return [];
    },
  });
  try {
    deliverSkillTo("personal", { skills: [skill] });
    const view = await dom.mount(
      <MemoryRouter>
        <TooltipProvider>
          <Assistant />
        </TooltipProvider>
      </MemoryRouter>,
    );
    try {
      const editor = () => view.container.querySelector('[aria-label="给 Agent 的消息"]')!;
      await dom.flush();
      await dom.act(async () => {
        (
          editor() as unknown as { editor: { commands: { insertContent: (s: string) => void } } }
        ).editor.commands.insertContent("我的草稿");
      });
      for (const [, , expected] of codes) {
        expect(view.container.textContent).toContain(expected);
        expect(view.container.textContent).not.toContain("internal error");
        expect(editor().textContent).toContain("我的草稿");
        expect(readSkillDelivery("personal")).toBeTruthy();
        await dom.click(
          [...view.container.querySelectorAll("button")].find(
            (item) => item.textContent === "重试",
          ),
        );
        await dom.flush();
      }
      expect(editor().textContent).toContain("我的草稿");
      expect(editor().textContent?.match(/角色定妆/g)).toHaveLength(1);
      expect(readSkillDelivery("personal")).toBeNull();
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    const transfer = readSkillDelivery("personal");
    if (transfer) acknowledgeSkillDelivery(transfer);
    useAgentStore.setState(before, true);
    restore();
    dom.restore();
  }
}, 20000);

test("小镜空白页使用共享品牌，示例可填入编辑，不会创建对话或画布", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  setToken("x." + btoa('{"user_id":147}') + ".x", 0);
  let calls = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "模型", vision: true, context_window: 4000 }],
    listPersonalSessions: async () => [],
    createPersonalSession: async () => {
      calls++;
      return makeSession("personal", "new");
    },
    listAgentSessions: async () => {
      calls++;
      return [];
    },
  });
  try {
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/assistant"]}>
        <TooltipProvider>
          <Assistant />
        </TooltipProvider>
      </MemoryRouter>,
    );
    try {
      await dom.flush();
      const welcome = view.container.querySelector('[aria-labelledby="assistant-welcome-title"]')!;
      expect(welcome?.querySelector("h1")?.textContent).toBe("今天想拍什么？");
      expect(welcome.querySelector('[data-slot="logo"]')).not.toBeNull();
      const choices = Array.from(welcome.querySelectorAll("button"));
      expect(choices).toHaveLength(3);
      await dom.click(choices.find((b) => b.textContent?.includes("拆解镜头")));
      await dom.flush();
      expect(view.container.querySelector('[aria-label="给 Agent 的消息"]')?.textContent).toContain(
        "拆成分镜",
      );
      expect(calls).toBe(0);
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    useAgentStore.setState(before, true);
    restore();
    dom.restore();
  }
}, 20000);

test("小镜从斜杠选择 3D 搭景时进入画布选择，取消只移除命令片段", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { MemoryRouter, Routes, Route, Link } = await import("react-router");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { stagedSkillDestination, clearSkillDestination } =
    await import("@/store/skill-destination");
  const { useAgentStore } = await import("@/store/agent");
  const api = await import("@/api/agent/skill");
  const item = { name: "sculta-3d", title: "场景白模" };
  const catalog = spyOn(api, "getAgentSkills").mockResolvedValue([
    { ...item, description: "搭建场景", source: "builtin" },
  ]);
  const before = useAgentStore.getState();
  setToken("x." + btoa('{"user_id":140}') + ".x", 0);
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "模型", vision: true, context_window: 4000 }],
    listPersonalSessions: async () => [],
  });
  try {
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/assistant"]}>
        <TooltipProvider>
          <Routes>
            <Route path="/assistant" element={<Assistant />} />
            <Route path="/skills/choose-canvas" element={<Link to="/assistant">取消</Link>} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>,
    );
    try {
      const editor = () => view.container.querySelector('[aria-label="给 Agent 的消息"]')!;
      await dom.flush();
      await dom.act(async () => {
        (
          editor() as unknown as { editor: { commands: { insertContent: (s: string) => void } } }
        ).editor.commands.insertContent("搭建灯塔 /sculta-3d");
      });
      await dom.flush();
      await dom.act(async () => {
        editor().dispatchEvent(
          new dom.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      });
      await dom.flush();
      expect(view.container.textContent).toContain("取消");
      expect(stagedSkillDestination()).toEqual({ skills: [item], text: "搭建灯塔" });
      await dom.click(view.container.querySelector("a"));
      await dom.flush();
      expect(editor().textContent?.trim()).toBe("搭建灯塔");
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    clearSkillDestination(stagedSkillDestination());
    useAgentStore.setState(before, true);
    catalog.mockRestore();
    restore();
    dom.restore();
  }
}, 20000);
