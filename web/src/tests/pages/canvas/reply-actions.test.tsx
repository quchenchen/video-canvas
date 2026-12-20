import { expect, test } from "bun:test";
import type { AgentEventDto } from "@/api/agent/type";
import { mockAgentApi } from "@/tests/helpers/agent-api";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { completedReplies } from "@/utils/agent/run-footer";

test("画布接续按本轮已读顺序补充技能，排除插话原文、其他引用和未生效的技能", () => {
  let seq = 0;
  const event = (run: string, type: string, data: AgentEventDto["data"]): AgentEventDto => ({
    session_id: "personal",
    canvas_id: "0",
    run_id: run,
    seq: ++seq,
    type,
    data,
    created_at: "",
  });
  const steer = (id: string, text: string) => event("a", "message.user", { id, steer: true, text });
  const first = "@[选角](skill:casting) 设计角色";
  const replies = completedReplies(
    [
      event("a", "message.user", { text: first }),
      steer("one", "私有补充 @[镜头](skill:shot) @[生成模型](model:m) @[参考](asset:1)"),
      steer("two", "@[重复选角](skill:casting) @[构图](skill:frame)"),
      steer("dropped", "@[丢弃](skill:lost)"),
      steer("waiting", "@[未读](skill:pending)"),
      event("a", "steer.dropped", { ids: ["dropped"] }),
      event("a", "steer.read", { ids: ["two", "one", "dropped", "unknown"] }),
      event("a", "steer.read", { ids: ["one"] }),
      steer("three", "@[另一个名称](skill:shot)"),
      event("a", "steer.read", { ids: ["three"] }),
      event("a", "message.done", { text: "最终方案" }),
      event("b", "message.user", { text: "下一轮" }),
      event("b", "steer.read", { ids: ["waiting"] }),
      event("b", "message.done", { text: "另一份答复" }),
    ],
    { a: { status: "succeeded", error: "" }, b: { status: "succeeded", error: "" } },
  );
  expect(replies.get("a")).toEqual({
    runId: "a",
    userText: first + "\n@[构图](skill:frame) @[镜头](skill:shot)",
    text: "最终方案",
  });
  expect(replies.get("b")?.userText).toBe("下一轮");
});

test("小镜逐轮展示已完成方案入口，只带本轮正文与可见卡片，保留原稿、复制和反馈", async () => {
  const dom = await installStaticMotionDom();
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  const { AgentPanel } = await import("@/pages/canvas/agent/agent-panel");
  const { MemoryRouter } = await import("react-router");
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { useAgentController } = await import("@/hooks/use-agent-controller");
  const { useAgentStore } = await import("@/store/agent");
  const before = useAgentStore.getState();
  const models = [{ key: "m", name: "模型", vision: true, context_window: 5000 }];
  const first = "@[角色定妆](skill:character-casting-turnaround) 设计角色";
  const events = [
    ["one", "message.user", { text: first }],
    ["one", "message.done", { text: "准备查询资料", thinking: "思考一" }],
    ["one", "tool.start", { id: "read", name: "skill_read" }],
    ["one", "tool.end", { id: "read", name: "skill_read", summary: "工具结果" }],
    ["one", "message.user", { text: "已读插话", steer: true }],
    ["one", "message.done", { text: "角色方案一", thinking: "私有思考二" }],
    ["one", "run.status", { status: "succeeded" }],
    ["two", "message.user", { text: "用表格列出机位" }],
    [
      "two",
      "card.shown",
      {
        id: "card",
        card: {
          kind: "table",
          title: "机位表",
          columns: ["编号", "运动"],
          rows: [{ cells: ["1", { text: "前推", ref: { type: "node", key: "private-node" } }] }],
          notes: [{ text: "注意轴线" }],
        },
      },
    ],
    ["two", "message.done", { text: "", thinking: "私有思考三" }],
    ["two", "run.status", { status: "succeeded" }],
    ["empty", "message.user", { text: "空回答" }],
    ["empty", "message.done", { text: "   ", thinking: "思考" }],
    ["empty", "run.status", { status: "succeeded" }],
    ["bad", "message.user", { text: "失败" }],
    ["bad", "message.done", { text: "未完成的回答" }],
    ["bad", "run.status", { status: "failed" }],
    ["live", "message.user", { text: "仍在运行" }],
    ["live", "message.done", { text: "进行中" }],
    ["live", "run.status", { status: "running" }],
  ].map(([run_id, type, data], index) => ({
    run_id,
    type,
    data,
    seq: index + 1,
    created_at: "",
    session_id: "p",
    canvas_id: "0",
  }));
  function session(personal: boolean) {
    return {
      id: personal ? "p" : "c",
      title: "会话",
      canvas_id: personal ? "0" : "canvas",
      mode: personal ? "personal" : "all",
      model_key: "m",
      last_seq: events.length,
      created_at: "",
      updated_at: "",
    };
  }
  const restore = mockAgentApi({
    listPersonalSessions: async () => [session(true)],
    listAgentSessions: async () => [session(false)],
    getAgentWatches: async () => [],
    getAgentHistory: async (id: string) => ({
      events: events.map((event) => ({ ...event, session_id: id })),
      has_more: false,
    }),
  });
  function Panel({ personal }: { personal: boolean }) {
    const ctl = useAgentController({
      canvasId: personal ? "personal" : "canvas",
      mode: personal ? "personal" : "all",
      models,
    });
    return (
      <AgentPanel
        ctl={ctl}
        models={models}
        nodes={[]}
        selection={[]}
        refNodes={[]}
        variant="embedded"
        initialDraft={{ text: "独立草稿", items: [] }}
        renderReplyActions={(reply, draft) => (
          <button data-reply={reply.runId} data-prompt={reply.userText} data-draft={draft.text}>
            {reply.text}
          </button>
        )}
      />
    );
  }
  try {
    for (const personal of [true, false]) {
      const view = await dom.mount(
        <MemoryRouter>
          <ReactFlowProvider>
            <TooltipProvider>
              <Panel personal={personal} />
            </TooltipProvider>
          </ReactFlowProvider>
        </MemoryRouter>,
      );
      try {
        await dom.flush();
        expect(view.container.querySelectorAll('[data-slot="run-feedback"]')).toHaveLength(4);
        expect(view.container.querySelectorAll('[aria-label="复制"]').length).toBeGreaterThan(0);
        const actions = [...view.container.querySelectorAll<HTMLButtonElement>("[data-reply]")];
        if (!personal) {
          expect(actions).toHaveLength(0);
          continue;
        }
        expect(actions.map((button) => button.dataset.reply)).toEqual(["one", "two"]);
        expect(actions[0].parentElement?.classList.contains("flex-wrap")).toBe(true);
        expect(actions[0].textContent).toBe("角色方案一");
        expect(actions[0].dataset.prompt).toBe(first);
        expect(actions[0].dataset.draft).toBe("独立草稿");
        expect(actions[1].dataset.prompt).toBe("用表格列出机位");
        for (const visible of ["机位表", "编号", "运动", "前推", "注意轴线"])
          expect(actions[1].textContent).toContain(visible);
        for (const hidden of ["private-node", "思考", "方案一"])
          expect(actions[1].textContent).not.toContain(hidden);
      } finally {
        await view.unmount();
        await dom.flush(10);
      }
    }
  } finally {
    restore();
    useAgentStore.setState(before, true);
    dom.restore();
  }
}, 20000);
