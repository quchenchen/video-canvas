import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReactFlowProvider } from "@xyflow/react";
import {
  CanvasSessionProvider,
  createCanvasCapabilities,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import { installDom } from "@/tests/helpers/dom";

const session = {
  state: {
    ended: false,
    title: "导演台画布",
    capabilities: createCanvasCapabilities(["open-agent", "edit-graph"]),
  },
  agent: { prepare: async () => ({}) },
  commands: { saveNow: async () => true },
} as unknown as CanvasSession;

test("热更新后新宿主仍能向旧版画布工作台与小镜入口提供同一份上下文", async () => {
  // 面板依赖的富文本编辑器在模块加载时检查浏览器环境，先安装 DOM，避免影响后续编辑器测试。
  const dom = await installDom();
  try {
    const current = await import("@/pages/canvas/agent-host");
    const { AgentDock, AgentHostProvider } = current;
    const { useCanvasAgentExtension } = await import("@/pages/canvas/canvas-agent-extension");
    function WorkbenchSlot() {
      const { extension } = useCanvasAgentExtension(session, "canvas");
      return <div data-extension={extension.id} />;
    }

    // Vite 用不同的查询串加载新模块，此时旧的工作台和新的 Provider 会短暂共存。
    const path = "@/pages/canvas/agent-host.tsx?t=refresh";
    const updated: typeof current = await import(path);
    expect(updated.AgentHostProvider).not.toBe(AgentHostProvider);
    const html = renderToStaticMarkup(
      <ReactFlowProvider>
        <CanvasSessionProvider value={session}>
          <updated.AgentHostProvider canvasId="canvas">
            <WorkbenchSlot />
            <AgentDock />
          </updated.AgentHostProvider>
        </CanvasSessionProvider>
      </ReactFlowProvider>,
    );
    expect(html).toContain('data-extension="agent"');
    // 真正缺少宿主时仍要报告配置错误，不能用静默返回空面板掩盖问题。
    expect(() => renderToStaticMarkup(<AgentDock />)).toThrow(
      "useAgentHost 必须在 AgentHostProvider 内部使用",
    );
  } finally {
    dom.restore();
  }
}, 20000);
