import { expect, test } from "bun:test";
import type { AgentController } from "@/hooks/use-agent-controller";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { MessageList } from "@/pages/canvas/agent/message-list";
import type { TimelineItem } from "@/utils/agent/timeline";
test("普通画布每轮文字只留一个常显复制，历史与当前各自复制对应原文", async () => {
  const dom = await installStaticMotionDom();
  const copied: string[] = [];
  Object.defineProperty(dom.win.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        copied.push(value);
      },
    },
  });
  const lines = ["第一条 **原文**", "第二条回答"];
  const timeline: TimelineItem[] = lines.flatMap((text, i): TimelineItem[] => [
    { type: "assistant", key: "reply" + i, thinking: "", text, streaming: false },
    { type: "run-feedback", runId: "r" + i, key: "footer" + i },
  ]);
  timeline.push({ type: "run-feedback", runId: "empty", key: "empty" });
  const ctl = {
    timeline,
    canvasMode: true,
    state: { feedback: { r0: { rating: 1, reasons: [], comment: "" } } },
  } as unknown as AgentController;
  try {
    const view = await dom.mount(
      <MessageList ctl={ctl} nodes={[]} refNodes={[]} showThinking={false} onScrolled={() => {}} />,
    );
    try {
      const buttons = [...view.container.querySelectorAll("button")];
      expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["复制", "复制"]);
      expect(view.container.textContent).not.toContain("感谢反馈");
      for (const b of buttons) {
        expect(b.closest(".opacity-0")).toBeNull();
        await dom.click(b);
      }
      expect(copied).toEqual(lines);
    } finally {
      await view.unmount();
    }
  } finally {
    dom.restore();
  }
});
