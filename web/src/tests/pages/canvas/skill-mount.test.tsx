import { expect, spyOn, test } from "bun:test";
import type { AgentEditorHandle } from "@/pages/canvas/agent/agent-editor";

import { installStaticMotionDom } from "@/tests/helpers/dom";
import { mockAgentApi } from "@/tests/helpers/agent-api";

test("指定画布交接：打开画布 Agent 并把技能 chip 插入输入框", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { MemoryRouter } = await import("react-router");
  const { CanvasEditorProviders } = await import("@/components/canvas-editor/editor-api");
  const { CanvasSessionProvider, createCanvasCapabilities } =
    await import("@/components/canvas-workbench/canvas-session");
  const { AgentDock, AgentHostProvider } = await import("@/pages/canvas/agent-host");
  const { useAgentStore } = await import("@/store/agent");
  const { deliverSkillTo, readSkillDelivery } = await import("@/store/skill-mount");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const restore = mockAgentApi({
    getAgentModels: async () => [
      { key: "mock", name: "测试模型", vision: true, context_window: 5000 },
    ],
    listAgentSessions: async () => [],
    getAgentHistory: async () => ({ events: [], has_more: false }),
  });
  const beforeAgent = useAgentStore.getState();
  localStorage.setItem("video_design_token", "x." + btoa('{"user_id":5}') + ".x");
  deliverSkillTo("canvas-1", { skills: [{ name: "director", title: "无限画布总导演" }] });
  const session = {
    state: {
      mode: "collaboration-editor",
      ended: false,
      capabilities: createCanvasCapabilities(["open-agent"]),
    },
    agent: {
      prepare: async () => ({}),
    },
  } as never;
  try {
    const view = await dom.mount(
      <MemoryRouter>
        <ReactFlowProvider>
          <TooltipProvider>
            <CanvasEditorProviders api={{ canvasId: "canvas-1" } as never} nodes={[]}>
              <CanvasSessionProvider value={session}>
                <AgentHostProvider canvasId="canvas-1">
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
      await dom.flush();
      const editor = view.container.querySelector('[aria-label="给 Agent 的消息"]');
      expect(editor).not.toBeNull();
      expect(editor?.textContent).toContain("无限画布总导演");
      expect(readSkillDelivery("canvas-1")).toBeNull();
      expect(view.container.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled).toBe(
        true,
      );
    } finally {
      await view.unmount();
      await dom.flush(10);
    }
  } finally {
    useAgentStore.setState(beforeAgent, true);

    restore();
    dom.restore();
  }
}, 20000);

test("斜杠只替换命令，中文组字、文件路径、重复选择和需要画布的技能分别处理", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { AgentEditor } = await import("@/pages/canvas/agent/agent-editor");
  const api = await import("@/api/agent/skill");
  const mock = spyOn(api, "getAgentSkills").mockResolvedValue([
    {
      name: "character-casting-turnaround",
      title: "角色定妆",
      description: "人物",
      source: "builtin",
    },
    { name: "director", title: "总导演", description: "画布", source: "builtin" },
  ]);
  const ref: { current: AgentEditorHandle | null } = {
    current: null,
  };
  const moved: string[] = [];
  let sent = 0;
  try {
    const view = await dom.mount(
      <AgentEditor
        handleRef={ref}
        nodes={[]}
        selection={[]}
        refNodes={[]}
        placeholder="请输入任务"
        onChange={() => {}}
        onSubmit={() => {
          sent++;
        }}
        onChooseSkill={(chip, draft) => {
          if (chip.id !== "director") return false;
          moved.push(draft);
          return true;
        }}
      />,
    );
    try {
      const editor = view.container.querySelector('[aria-label="给 Agent 的消息"]')!;
      const setText = async (value: string) => {
        await dom.act(async () => ref.current?.setText(value));
        await dom.flush();
      };
      const enter = (isComposing = false) =>
        dom.act(async () => {
          editor.dispatchEvent(
            new dom.win.KeyboardEvent("keydown", {
              key: "Enter",
              isComposing,
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      await setText("先看 /tmp/casting");
      expect(dom.win.document.querySelector('[role="listbox"]')).toBeNull();
      await setText("保留前文 /casting");
      expect(dom.win.document.querySelector('[role="listbox"]')?.textContent).toContain("角色定妆");
      await enter(true);
      expect(ref.current?.getText()).toBe("保留前文 /casting");
      await enter();
      expect(ref.current?.getText()).toContain(
        "保留前文 @[角色定妆](skill:character-casting-turnaround)",
      );
      await dom.act(async () =>
        ref.current?.insertChip({
          type: "skill",
          id: "character-casting-turnaround",
          name: "角色定妆",
        }),
      );
      expect(ref.current?.getText().match(/角色定妆/g)).toHaveLength(1);
      await setText("这段话要保留 /director");
      await enter();
      expect(moved).toEqual(["这段话要保留 "]);
      expect(ref.current?.getText()).toBe("这段话要保留 ");
      await dom.act(async () =>
        ref.current?.insertChip({ type: "skill", id: "director", name: "总导演" }),
      );
      expect(moved).toEqual(["这段话要保留 ", "这段话要保留 "]);
      expect(sent).toBe(0);
    } finally {
      await view.unmount();
      await dom.flush(15);
    }
  } finally {
    mock.mockRestore();
    dom.restore();
  }
}, 20000);

test("短剧助手网络错误与未配置模型分开，重试后仅在短剧会话中使用，不能消费画布投递", async () => {
  const dom = await installStaticMotionDom();
  const { DramaAssistantProvider } = await import("@/pages/drama/assistant/use-drama-assistant");
  const { AssistantPane } = await import("@/pages/drama/assistant/assistant-pane");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { deliverSkillTo, readSkillDelivery, acknowledgeSkillDelivery } =
    await import("@/store/skill-mount");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  localStorage.setItem("video_design_token", "x." + btoa('{"user_id":544}') + ".x");
  deliverSkillTo("drama-canvas", { skills: [{ name: "director", title: "画布总导演" }] });
  let loads = 0;
  const restore = mockAgentApi({
    getAgentModels: async () => {
      if (++loads === 1) throw new Error("offline");
      return [{ key: "m1", name: "模型", vision: true, context_window: 2048 }];
    },
    listAgentSessions: async () => [
      { id: "s1", mode: "all", canvas_id: "drama-canvas", title: "画布私聊" },
    ],
  });
  try {
    const view = await dom.mount(
      <TooltipProvider>
        <DramaAssistantProvider
          drama={{ canvasId: "drama-canvas" } as never}
          refresh={async () => {}}
        >
          <AssistantPane />
        </DramaAssistantProvider>
      </TooltipProvider>,
    );
    try {
      expect(view.container.textContent).toContain("小镜模型加载失败");
      expect(view.container.textContent).not.toContain("联系管理员");
      await dom.click(view.container.querySelector("button"));
      await dom.flush();
      expect(view.container.querySelector('[aria-label="短剧助手"]')).not.toBeNull();
      expect(view.container.textContent).not.toContain("画布私聊");
      expect(view.container.textContent).not.toContain("画布总导演");
      expect(readSkillDelivery("drama-canvas")).toBeTruthy();
    } finally {
      await view.unmount();
      await dom.flush(15);
    }
  } finally {
    const transfer = readSkillDelivery("drama-canvas");
    if (transfer) acknowledgeSkillDelivery(transfer);
    restore();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);
