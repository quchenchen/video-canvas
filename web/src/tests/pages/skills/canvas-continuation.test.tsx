import { expect, spyOn, test } from "bun:test";
import { StrictMode } from "react";
import { MemoryRouter, Routes, Route, useParams } from "react-router";
import { ReactFlowProvider } from "@xyflow/react";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { mockAgentApi } from "@/tests/helpers/agent-api";
import { setToken } from "@/utils/storage/token";
import { useAgentStore } from "@/store/agent";
import { useCreditsStore } from "@/store/credits";
import service from "@/utils/requests/service";
import type { StartAgentRunReq } from "@/api/agent/type";

const answer = "五列方案：剧本 → 商品图、角色卡 → 四张关键帧 → 四段视频 → 配乐。";
const otherReply = "另一轮的秘密";
const history = (skill: boolean, inspect = false) =>
  [
    ["prev", "message.user", { text: "上轮的消息" }],
    ["prev", "message.done", { text: otherReply }],
    ["prev", "run.status", { status: "succeeded" }],
    [
      "cur",
      "message.user",
      {
        text: inspect
          ? "只检查已有画布，不要搭建或修改"
          : (skill ? "@[口播](skill:commerce-ugc-15s-ad) " : "") + "请搭画布，不要复制我的输入",
      },
    ],
    ["cur", "message.done", { text: answer + " @[假引用](skill:cli)", thinking: "内部思考" }],
    ["cur", "run.status", { status: "succeeded" }],
  ].map(([run_id, type, data], i) => ({
    run_id,
    type,
    data,
    session_id: "p",
    canvas_id: "0",
    seq: i + 1,
    created_at: new Date(1000 * i).toISOString(),
  }));

const scenarios = [
  "new",
  "existing",
  "inspect",
  "failed",
  "readonly",
  "account",
  "reload",
] as const;
async function setup(mode: (typeof scenarios)[number]) {
  const dom = await installStaticMotionDom();
  // StrictMode 的第二次挂载会经过浮窗动画，motion 需要浏览器的 NodeList。
  const previous = Object.getOwnPropertyDescriptor(globalThis, "NodeList");
  Object.defineProperty(globalThis, "NodeList", { value: dom.win.NodeList, configurable: true });
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { default: Assistant } = await import("@/pages/skills/assistant");
  const { default: Pick } = await import("@/pages/skills/choose-canvas");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { CanvasEditorProviders } = await import("@/components/canvas-editor/editor-api");
  const { CanvasSessionProvider, createCanvasCapabilities } =
    await import("@/components/canvas-workbench/canvas-session");
  const { AgentHostProvider, AgentDock } = await import("@/pages/canvas/agent-host");
  const { readSkillDelivery, acknowledgeSkillDelivery } = await import("@/store/skill-mount");
  const { clearSkillDestination, stagedSkillDestination } =
    await import("@/store/skill-destination");
  const before = useAgentStore.getState();
  const credits = useCreditsStore.getState();
  useCreditsStore.setState({ refresh: async () => {} });
  setToken(
    "x." +
      btoa(
        JSON.stringify({
          user_id: 218 + scenarios.indexOf(mode),
        }),
      ) +
      ".x",
    0,
  );
  const starts: StartAgentRunReq[] = [];
  const sessions: string[] = [];
  let prepared = 0;
  let attempts = 0;
  const models = [{ key: "m", name: "对话", vision: false, context_window: 8192 }];
  const restore = mockAgentApi({
    getAgentModels: async () => models,
    listPersonalSessions: async () => [
      { id: "p", mode: "personal", canvas_id: "0", model_key: "m", title: "广告" },
    ],
    getAgentHistory: async () => ({
      events: history(mode !== "existing", mode === "inspect"),
      has_more: false,
    }),
    listAgentSessions: async () => {
      if (mode === "reload" && attempts++ === 0) throw Error("offline");
      return [{ id: "old", canvas_id: "new-board", mode: "all", title: "无关历史" }];
    },
    createAgentSession: async (id: string) => {
      sessions.push(id);
      return { id: "next", mode: "all", canvas_id: id, model_key: "m", title: "接手" };
    },
    startAgentRun: async (id: string, req: StartAgentRunReq) => {
      starts.push(req);
      if (mode === "failed") throw Error("offline");
      return { id: "rr", session_id: id, status: "running" };
    },
  });
  const get = spyOn(service, "get").mockImplementation((async (url: string) => {
    if (url === "/canvas") return { list: [{ id: "old-board", title: "旧画布" }], total: 1 };
    if (url === "/canvas/old-board")
      return { id: "old-board", payload_json: { nodes: [], edges: [] } };
    throw Error(url);
  }) as never);
  const post = spyOn(service, "post").mockImplementation((async (
    url: string,
    payload: { payload_json: unknown },
  ) => {
    if (url !== "/canvas") throw Error(url);
    if (mode === "account") setToken("x." + btoa('{"user_id":219}') + ".x", 0);
    return { id: "new-board", payload_json: payload.payload_json };
  }) as never);
  function Board() {
    const { id } = useParams();
    const readonly = mode === "readonly";
    const session = {
      state: {
        mode: "personal",
        ended: false,
        capabilities: createCanvasCapabilities(
          readonly ? ["open-agent"] : ["open-agent", "edit-graph"],
        ),
      },
      commands: { saveNow: async () => true },
      agent: {
        prepare: async () => {
          prepared++;
          return { collaboration_epoch: 7 };
        },
      },
    };
    return (
      <ReactFlowProvider>
        <CanvasEditorProviders
          api={
            {
              canvasId: id,
              readOnly: readonly,
              initialized: true,
              graphAdapter: { policy: readonly ? "readonly" : "editable" },
            } as never
          }
          nodes={[]}
        >
          <CanvasSessionProvider value={session as never}>
            <AgentHostProvider canvasId={id!}>
              <StrictMode>
                <AgentDock />
              </StrictMode>
            </AgentHostProvider>
          </CanvasSessionProvider>
        </CanvasEditorProviders>
      </ReactFlowProvider>
    );
  }
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/assistant"]}>
      <TooltipProvider>
        <Routes>
          <Route path="/assistant" element={<Assistant />} />
          <Route path="/skills/choose-canvas" element={<Pick />} />
          <Route path="/canvas/:id" element={<Board />} />
        </Routes>
      </TooltipProvider>
    </MemoryRouter>,
  );
  const find = (name: string) =>
    [...view.container.querySelectorAll("button")]
      .filter((x) => x.textContent?.includes(name))
      .at(-1);
  const wait = async (f: () => boolean) => {
    for (let i = 0; i < 80 && !f(); i++) await dom.flush(10);
    expect(f()).toBe(true);
  };
  const editor = () => view.container.querySelector<HTMLElement>('[aria-label="给 Agent 的消息"]');
  return {
    dom,
    find,
    view,
    starts,
    sessions,
    post,
    wait,
    editor,
    prepared: () => prepared,
    dispose: async () => {
      await view.unmount();
      await dom.flush(10);
      for (const id of ["new-board", "old-board"]) {
        const t = readSkillDelivery(id);
        if (t) acknowledgeSkillDelivery(t);
      }
      clearSkillDestination(stagedSkillDestination());
      clearSkillDestination(stagedSkillDestination("continue"));
      post.mockRestore();
      get.mockRestore();
      restore();
      useAgentStore.setState(before, true);
      useCreditsStore.setState(credits, true);
      if (previous) Object.defineProperty(globalThis, "NodeList", previous);
      else Reflect.deleteProperty(globalThis, "NodeList");
      dom.restore();
    },
  };
}

for (const mode of scenarios)
  test(
    "小镜从指定答复接续到真实画布 · " + mode,
    async () => {
      const h = await setup(mode);
      try {
        const label = mode === "existing" || mode === "inspect" ? "选择已有画布" : "新建画布并继续";
        await h.wait(() => !!h.find(label));
        expect(h.view.container.textContent).toContain("对话计费");
        expect(h.post).not.toHaveBeenCalled();
        expect(h.starts).toHaveLength(0);
        await h.dom.act(async () => {
          const b = h.find(label)!;
          b.click();
          b.click();
        });
        if (mode === "existing" || mode === "inspect") {
          await h.wait(() => !!h.find("旧画布"));
          expect(h.view.container.textContent).toContain(answer);
          expect(h.view.container.querySelector('[data-testid="new-canvas"]')).toBeNull();
          expect(h.starts).toHaveLength(0);
          if (mode === "existing") {
            const opt = h.view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
            expect(opt?.checked).toBe(false);
            await h.dom.click(opt!);
            expect(h.view.container.textContent).toContain("在这张画布继续搭建");
          }
          await h.dom.click(h.find("旧画布"));
          if (mode === "inspect") {
            await h.wait(() => !!h.editor()?.textContent?.includes(answer));
            await h.dom.flush(60);
            expect(h.starts).toHaveLength(0);
            expect(h.post).not.toHaveBeenCalled();
            expect(h.editor()?.textContent).not.toContain("搭建所需节点");
            return;
          }
          expect(h.post).not.toHaveBeenCalled();
        } else {
          await h.wait(() => h.post.mock.calls.length === 1);
          const raw = JSON.stringify(h.post.mock.calls[0]?.[1]);
          expect(raw).toContain('"kind":"script"');
          expect(raw).toContain('"label":"小镜方案"');
          expect(raw).toContain(answer);
          for (const text of [otherReply, "内部思考", "不要复制我的输入", "skill:cli"])
            expect(raw).not.toContain(text);
        }
        if (mode === "reload") {
          await h.wait(() => !!h.find("重试"));
          await h.dom.click(h.find("重试"));
          await h.wait(() => !!h.editor());
          await h.dom.flush(40);
          expect(h.starts).toEqual([]);
          expect(h.editor()?.textContent).toContain("小镜方案");
          return;
        }
        if (mode === "account" || mode === "readonly") {
          if (mode === "readonly")
            await h.wait(() => !!h.editor()?.textContent?.includes("小镜方案"));
          expect(h.sessions).toEqual([]);
          expect(h.starts).toEqual([]);
          if (mode === "readonly") expect(h.editor()?.textContent).toContain("小镜方案");
          return;
        }
        await h.wait(() => !!h.starts.length);
        await h.dom.flush(60);
        expect(h.starts).toHaveLength(1);
        expect(h.prepared()).toBe(1);
        expect(h.sessions).toEqual([mode === "existing" ? "old-board" : "new-board"]);
        const req = h.starts[0]!;
        expect(req.mode).toBe("all");
        expect(req.collaboration_epoch).toBe(7);
        expect(req.message).toContain("请根据这份小镜方案");
        expect(req.message).toContain(
          mode === "existing" ? answer : "@[口播](skill:commerce-ugc-15s-ad)",
        );
        expect(req.message).not.toContain("skill:cli");
        expect(req.message).not.toContain(otherReply);
        if (mode === "failed") expect(h.editor()?.textContent).toContain("小镜方案");
        else expect(h.editor()?.textContent?.trim()).toBe("");
      } finally {
        await h.dispose();
      }
    },
    20000,
  );
