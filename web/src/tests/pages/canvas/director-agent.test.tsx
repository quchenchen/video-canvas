import { expect, spyOn, test } from "bun:test";
import { StrictMode, useState, useLayoutEffect } from "react";
import type { FlowNode } from "@/types";
import { ReactFlowProvider, useStoreApi } from "@xyflow/react";
import { MemoryRouter } from "react-router";
import { CanvasEditorProviders, type CanvasEditorApi } from "@/components/canvas-editor/editor-api";
import {
  CanvasSessionProvider,
  collaborationCapabilities,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import {
  DirectorPromptBar,
  DirectorAgentButton,
  DirectorConversation,
} from "@/components/director/director-assistant";
import { useDirectorAgent } from "@/components/director/use-director-agent";
import { useDirectorStore } from "@/store/director";
import { useCreditsStore } from "@/store/credits";
import { useAgentStore } from "@/store/agent";
import { createDefaultScene } from "@/utils/director/scene";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { mockAgentApi } from "@/tests/helpers/agent-api";

function Stage() {
  const agent = useDirectorAgent("stage-A", "confirmed");
  return (
    <>
      <DirectorAgentButton agent={agent} />
      <DirectorPromptBar agent={agent} visible={!agent.open} />
      <DirectorConversation agent={agent} label="摄影棚 A" drawer={false} width={380} />
    </>
  );
}

test("真实画布小镜宿主在导演台共享会话，带节点和协作 epoch，忽略无关画布选区", async () => {
  const dom = await installStaticMotionDom();
  const { AgentHostProvider, AgentDock } = await import("@/pages/canvas/agent-host");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const requests: Array<{ message: string; collaboration_epoch: string }> = [];
  const order: string[] = [];
  const restore = mockAgentApi({
    getAgentModels: async () => [
      { key: "mock", name: "测试模型", vision: true, context_window: 5000 },
    ],
    listAgentSessions: async () => [],
    createAgentSession: async () => ({
      id: "session-stage",
      canvas_id: "board-test",
      title: "导演台测试",
      mode: "all",
      model_key: "mock",
      last_seq: 0,
      created_at: "2026-11-02T06:00:00Z",
      updated_at: "2026-11-02T06:00:00Z",
    }),
    startAgentRun: async (
      _session: string,
      request: { message: string; collaboration_epoch: string },
    ) => {
      order.push("send");
      requests.push(request);
      return { id: "stage-run", session_id: "session-stage", status: "running" };
    },
    getAgentWatches: async () => [],
    getAgentHistory: async () => ({ events: [], has_more: false }),
  });
  const credits = useCreditsStore.getState().refresh;
  const before = useAgentStore.getState();
  useCreditsStore.setState({ refresh: async () => {} });
  const session = {
    state: {
      mode: "collaboration-editor",
      ended: false,
      capabilities: collaborationCapabilities("editor", true, false),
    },
    commands: {
      saveNow: async () => {
        order.push("save");
        return true;
      },
    },
    agent: {
      prepare: async () => {
        order.push("prepare");
        return { collaboration_epoch: "17" };
      },
    },
  } as unknown as CanvasSession;
  const scene = createDefaultScene();
  useDirectorStore.getState().open("stage-A", scene, { canvasId: "board-test" });
  try {
    const view = await dom.mount(
      <MemoryRouter>
        <ReactFlowProvider>
          <TooltipProvider>
            <CanvasEditorProviders
              api={{ canvasId: "board-test" } as CanvasEditorApi}
              nodes={[
                {
                  type: "canvas",
                  id: "extra",
                  position: { x: 0, y: 0 },
                  selected: true,
                  data: { kind: "script", label: "错误选区" },
                },
                {
                  type: "canvas",
                  id: "stage-A",
                  position: { x: 0, y: 0 },
                  data: { kind: "director", label: "摄影棚 A", scene },
                },
              ]}
            >
              <CanvasSessionProvider value={session}>
                <AgentHostProvider canvasId="board-test">
                  <Stage />
                  <AgentDock />
                </AgentHostProvider>
              </CanvasSessionProvider>
            </CanvasEditorProviders>
          </TooltipProvider>
        </ReactFlowProvider>
      </MemoryRouter>,
    );
    try {
      await dom.flush();
      const root = view.container;
      await dom.type(root.querySelector('[aria-label="描述要搭建的场景"]'), "加入背景墙");
      await dom.click(root.querySelector('[aria-label="发送给小镜"]'));
      await dom.flush();
      expect(requests).toHaveLength(1);
      expect(order).toEqual(["save", "prepare", "send"]);
      expect(requests[0].message).toContain('nodeId="stage-A"');
      expect(requests[0].message).not.toContain("extra");
      expect(requests[0].collaboration_epoch).toBe("17");
      expect(root.querySelectorAll('[aria-label="小镜 · 3D 导演台"]')).toHaveLength(1);
      expect(root.textContent).toContain("导演台 · 摄影棚 A");
      expect(root.textContent).not.toContain("错误选区");
    } finally {
      await view.unmount();
      // TipTap 在卸载后的定时器内销毁编辑器，待清理结束再恢复全局 DOM。
      await dom.flush(10);
    }
  } finally {
    useDirectorStore.getState().reset();
    useCreditsStore.setState({ refresh: credits });
    useAgentStore.setState(before, true);
    restore();
    dom.restore();
  }
}, 20000);

function OpenStage() {
  const nodeId = useDirectorStore((state) => state.nodeId);
  return nodeId === "stage-A" ? <Stage /> : null;
}

test("技能交接只打开指定导演台并预填小镜，不发送消息；节点丢失或撤权时保留选择", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { AgentHostProvider, AgentDock } = await import("@/pages/canvas/agent-host");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { deliverSkillTo, readSkillDelivery, acknowledgeSkillDelivery } =
    await import("@/store/skill-mount");
  const { setToken } = await import("@/utils/storage/token");
  const webgl = await import("@/utils/director/webgl");
  const { toast } = await import("sonner");
  const warning = spyOn(toast, "warning").mockReturnValue("target");
  const supported = spyOn(webgl, "supportsWebGL2").mockReturnValue(true);
  const before = useAgentStore.getState();
  let starts = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "模型", vision: true, context_window: 4000 }],
    listAgentSessions: async () => [],
    startAgentRun: async () => {
      starts++;
    },
  });
  const scene = createDefaultScene();
  const canvasId = "board-stage-transfer";
  const delivery = {
    skills: [{ name: "sculta-3d", title: "场景白模" }],
    text: "搭建灯塔",
    directorNodeId: "stage-A",
  };
  setToken("x." + btoa('{"user_id":927}') + ".x", 0);
  const mount = async (exists: boolean, editable: boolean) => {
    const session = {
      state: { ended: false, capabilities: collaborationCapabilities("editor", editable, false) },
      commands: { saveNow: async () => true },
      agent: { prepare: async () => ({}) },
    } as unknown as CanvasSession;
    const view = await dom.mount(
      <MemoryRouter>
        <ReactFlowProvider>
          <TooltipProvider>
            <CanvasEditorProviders
              api={{ canvasId, readOnly: !editable } as CanvasEditorApi}
              nodes={(exists ? ["other", "stage-A"] : ["other"]).map((id) => ({
                type: "canvas",
                id,
                position: { x: 0, y: 0 },
                data: { kind: "director", label: id, scene },
              }))}
            >
              <CanvasSessionProvider value={session}>
                <AgentHostProvider canvasId={canvasId}>
                  <OpenStage />
                  <AgentDock />
                </AgentHostProvider>
              </CanvasSessionProvider>
            </CanvasEditorProviders>
          </TooltipProvider>
        </ReactFlowProvider>
      </MemoryRouter>,
    );
    await dom.flush();
    return view;
  };
  try {
    expect(() => deliverSkillTo(canvasId, { ...delivery, directorNodeId: undefined })).toThrow(
      "请先选择 3D 导演台",
    );
    expect(() => deliverSkillTo("personal", delivery)).toThrow("请先选择导演台所在的画布");
    deliverSkillTo(canvasId, delivery);
    expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
    for (const [exists, editable] of [
      [false, true],
      [true, false],
    ] as const) {
      warning.mockClear();
      const view = await mount(exists, editable);
      try {
        expect(useDirectorStore.getState().nodeId).toBeNull();
        expect(warning).toHaveBeenCalled();
        expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
        expect(view.container.querySelector('[aria-label="给 Agent 的消息"]')).toBeNull();
        if (editable) {
          await dom.act(async () => {
            dom.win.dispatchEvent(
              new dom.win.KeyboardEvent("keydown", {
                key: "/",
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          });
          await dom.flush();
          const ordinary = view.container.querySelector('[aria-label="给 Agent 的消息"]');
          expect(ordinary).not.toBeNull();
          expect(ordinary?.textContent).not.toContain("场景白模");
          expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
        }
      } finally {
        await view.unmount();
        await dom.flush(10);
      }
    }
    const view = await mount(true, true);
    try {
      expect(useDirectorStore.getState().nodeId).toBe("stage-A");
      expect(useDirectorStore.getState().canvasId).toBe(canvasId);
      expect(view.container.querySelectorAll('[aria-label="给 Agent 的消息"]')).toHaveLength(1);
      const pane = view.container.querySelector('[aria-label="小镜 · 3D 导演台"]');
      expect(pane?.textContent).toContain("场景白模");
      expect(pane?.textContent).toContain("搭建灯塔");
      expect(starts).toBe(0);
      expect(readSkillDelivery(canvasId)).toBeNull();
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    const transfer = readSkillDelivery(canvasId);
    if (transfer) acknowledgeSkillDelivery(transfer);
    warning.mockRestore();
    supported.mockRestore();
    restore();
    useDirectorStore.getState().reset();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);

test("技能选择空画布在原编辑器建台，确认保存后才预填，复用已有导演台并防止重复创建", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { AgentHostProvider, AgentDock } = await import("@/pages/canvas/agent-host");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { deliverSkillTo, readSkillDelivery, acknowledgeSkillDelivery } =
    await import("@/store/skill-mount");
  const { setToken } = await import("@/utils/storage/token");
  const webgl = await import("@/utils/director/webgl");
  const { toast } = await import("sonner");
  const warning = spyOn(toast, "warning").mockReturnValue("target");
  const supported = spyOn(webgl, "supportsWebGL2").mockReturnValue(true);
  const before = useAgentStore.getState();
  const restore = mockAgentApi({
    getAgentModels: async () => [{ key: "m", name: "模型", vision: true, context_window: 4000 }],
    listAgentSessions: async () => [],
  });
  setToken("x." + btoa('{"user_id":931}') + ".x", 0);
  const canvasId = "board-stage-create";
  const delivery = {
    skills: [{ name: "sculta-3d", title: "场景白模" }],
    text: "搭建灯塔",
    directorNodeId: "stage-A",
    createDirectorIfMissing: true,
  };
  const director = (id: string): FlowNode => ({
    id,
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "director", label: id, scene: createDefaultScene() },
  });
  const trace: string[] = [];
  let finishSave = (_result: boolean) => {};
  let revoke = () => {};
  let remove = () => {};
  let captured = false;
  let initialized = false;
  let initializationChecks = 0;
  function Editor({ ids }: { ids: string[] }) {
    const flow = useStoreApi();
    useLayoutEffect(() => {
      flow.setState({ panZoom: {} as never });
    }, [flow]);
    const [nodes, setNodes] = useState(() => ids.map(director));
    const [editable, setEditable] = useState(true);
    useLayoutEffect(() => {
      revoke = () => setEditable(false);
      remove = () => setNodes([]);
    }, []);
    const saveNow = () =>
      new Promise<boolean>((resolve) => {
        trace.push("save:" + nodes.map((node) => node.id).join(","));
        captured = true;
        finishSave = resolve;
      });
    const api = {
      canvasId,
      readOnly: !editable,
      get initialized() {
        initializationChecks++;
        return initialized;
      },
      getNodes: () => nodes,
      graphAdapter: {
        // 协作画布可在 flush() 时才采集刚创建的节点，未采集时乐观图仍为空。
        read: () => ({ nodes: captured ? nodes : [], edges: [] }),
        policy: editable ? "editable" : "readonly",
      },
      createDirectorAtCenter: (id: string) => {
        trace.push("create:" + id);
        setNodes((prev) => [...prev, director(id)]);
      },
      saveNow,
    } as unknown as CanvasEditorApi;
    const session = {
      state: { ended: false, capabilities: collaborationCapabilities("editor", editable, false) },
      commands: { saveNow },
      agent: { prepare: async () => ({}) },
    } as unknown as CanvasSession;
    return (
      <CanvasEditorProviders api={api} nodes={nodes}>
        <CanvasSessionProvider value={session}>
          <AgentHostProvider canvasId={canvasId}>
            <OpenStage />
            <StrictMode>
              <AgentDock />
            </StrictMode>
          </AgentHostProvider>
        </CanvasSessionProvider>
      </CanvasEditorProviders>
    );
  }
  async function mount(ids: string[]) {
    warning.mockClear();
    trace.length = 0;
    captured = !!ids.length;
    return dom.mount(
      <MemoryRouter>
        <ReactFlowProvider>
          <TooltipProvider>
            <Editor ids={ids} />
          </TooltipProvider>
        </ReactFlowProvider>
      </MemoryRouter>,
    );
  }
  const until = async (ready: () => boolean) => {
    for (let n = 0; n < 100 && !ready(); n++) await dom.flush(10);
    expect(ready()).toBe(true);
  };
  try {
    expect(() =>
      deliverSkillTo(canvasId, { ...delivery, skills: [{ name: "director", title: "导演" }] }),
    ).toThrow();
    for (const scenario of [
      "unsupported",
      "ambiguous",
      "reuse",
      "revoke",
      "rollback",
      "retry",
      "initializing",
      "create",
    ]) {
      initialized = scenario !== "initializing";
      initializationChecks = 0;
      supported.mockReturnValue(scenario !== "unsupported");
      deliverSkillTo(canvasId, {
        ...delivery,
        directorNodeId: scenario === "reuse" ? "reserved" : "stage-A",
      });
      const view = await mount(
        scenario === "reuse" ? ["stage-A"] : scenario === "ambiguous" ? ["stage-A", "stage-B"] : [],
      );
      try {
        if (scenario === "unsupported" || scenario === "ambiguous") {
          await until(() => warning.mock.calls.length > 0);
          expect(trace).toEqual([]);
          expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
          expect(useDirectorStore.getState().nodeId).toBeNull();
          continue;
        }
        if (scenario === "initializing") {
          // 视口已经就绪，但编辑器的 onInit 尚未接通正常保存流程。
          await until(() => initializationChecks > 0 || trace.length > 0);
          expect(trace).toEqual([]);
          expect(readSkillDelivery(canvasId)?.creationStarted).toBeFalsy();
          initialized = true;
        }
        if (scenario !== "reuse") {
          await until(() => trace.length >= 2);
          expect(trace).toEqual(["create:stage-A", "save:stage-A"]);
          expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
          expect(useDirectorStore.getState().nodeId).toBeNull();
          if (scenario === "revoke") await dom.act(async () => revoke());
          if (scenario === "rollback") await dom.act(async () => remove());
          await dom.act(async () => finishSave(scenario !== "retry"));
          if (scenario === "revoke" || scenario === "rollback" || scenario === "retry") {
            await until(() => warning.mock.calls.length > 0);
            expect(readSkillDelivery(canvasId)?.delivery).toEqual(delivery);
            expect(useDirectorStore.getState().nodeId).toBeNull();
            if (scenario !== "retry") continue;
            const action = warning.mock.calls.at(-1)?.[1]?.action;
            if (!action || typeof action !== "object" || !("onClick" in action))
              throw Error("缺少重试保存入口");
            await dom.act(async () => {
              action.onClick({} as never);
            });
            await until(() => trace.length === 3);
            expect(trace).toEqual(["create:stage-A", "save:stage-A", "save:stage-A"]);
            await dom.act(async () => finishSave(true));
          }
        }
        await until(() => readSkillDelivery(canvasId) === null);
        expect(useDirectorStore.getState().nodeId).toBe("stage-A");
        expect(
          view.container.querySelector('[aria-label="小镜 · 3D 导演台"]')?.textContent,
        ).toContain("搭建灯塔");
        if (scenario === "reuse") expect(trace).toEqual([]);
      } finally {
        await view.unmount();
        await dom.flush(10);
        useDirectorStore.getState().reset();
      }
    }
  } finally {
    const transfer = readSkillDelivery(canvasId);
    if (transfer) acknowledgeSkillDelivery(transfer);
    warning.mockRestore();
    supported.mockRestore();
    restore();
    useDirectorStore.getState().reset();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);
