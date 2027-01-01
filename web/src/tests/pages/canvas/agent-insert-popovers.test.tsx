import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { expect, mock, spyOn, test } from "bun:test";

import { installStaticMotionDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

test("素材模型和技能打开独立的清透列表，选择后插入对应引用", async () => {
  const dom = await installStaticMotionDom();
  const { ModelPopover } = await import("@/pages/canvas/agent/model-popover");
  const { SkillPopover } = await import("@/pages/canvas/agent/skill-popover");
  const { useModelsStore } = await import("@/store/models");
  const previous = useModelsStore.getState().byKind;
  useModelsStore.setState({
    byKind: {
      image: {
        status: "ready",
        loadedAt: Date.now(),
        models: [
          {
            key: "image-model",
            kind: "image",
            label: "图像模型",
            pricing: { billing: "per_call", unit: 4 },
            capabilities: {
              refs: {
                image: { on: false, max: 0, max_mb: 0 },
                video: { on: false, max: 0, max_mb: 0 },
                audio: { on: false, max: 0, max_mb: 0 },
              },
              prompt: { max_length: 2000 },
            },
          },
        ],
      },
      video: { status: "ready", loadedAt: Date.now(), models: [] },
    },
  });
  const description = "读取已选剧本，整理场景、人物和镜头。".repeat(8);
  const skills = spyOn(service, "get").mockResolvedValue([
    { name: "storyboard", title: "逐镜分镜", description, source: "builtin" },
  ]);
  const onPick = mock(() => {});
  try {
    const view = await dom.mount(
      <>
        <ModelPopover onPick={onPick} />
        <SkillPopover onPick={onPick} />
      </>,
    );
    try {
      const panel = () =>
        dom.win.document.querySelector('[data-slot="popover-content"][data-open]');
      await dom.click(view.container.querySelector('[aria-label="插入模型"]'));
      expect(panel()?.classList.contains("bg-chrome")).toBe(true);
      expect(panel()?.querySelector("header")?.textContent).toBe("素材模型图片视频");
      await dom.click(panel()?.querySelector('[role="radio"][aria-checked="false"]'));
      expect(panel()?.textContent).toContain("还没有已发布的视频模型");
      await dom.click(panel()?.querySelector('[role="radio"][aria-checked="false"]'));
      const model = panel()?.querySelector("li button");
      expect(model?.textContent).toContain("4 积分");
      await dom.click(model);
      expect(onPick).toHaveBeenCalledWith({ type: "model", id: "image-model", name: "图像模型" });
      expect(panel()).not.toBeNull();
      await dom.click(view.container.querySelector('[aria-label="插入模型"]'));

      await dom.click(view.container.querySelector('[aria-label="插入技能"]'));
      expect(panel()?.classList.contains("bg-chrome")).toBe(true);
      expect(panel()?.querySelector('header input[aria-label="搜索技能"]')).not.toBeNull();
      const skill = panel()?.querySelector("li button");
      expect(skill?.querySelector(".line-clamp-2")?.textContent).toBe(description);
      expect(skill?.getAttribute("title")).toBe(description);
      await dom.click(skill);
      expect(onPick).toHaveBeenCalledWith({ type: "skill", id: "storyboard", name: "逐镜分镜" });
      expect(panel()).toBeNull();
    } finally {
      await view.unmount();
    }
  } finally {
    useModelsStore.setState({ byKind: previous });
    skills.mockRestore();
    dom.restore();
  }
});

test("画布加号菜单可留存草稿、取回和插入工具，底栏无冗余入口", async () => {
  const dom = await installStaticMotionDom();
  const { AgentComposer } = await import("@/pages/canvas/agent/agent-composer");
  const { useAgentAttachments } = await import("@/hooks/use-agent-attachments");
  const hold = mock(() => {}),
    restore = mock(() => {}),
    stop = mock(() => {});
  function Host({ busy, hasDraft }: { busy: boolean; hasDraft: boolean }) {
    const attachments = useAgentAttachments();
    return (
      <AgentComposer
        text={busy ? "第二镜改夜景" : ""}
        onTextChange={() => {}}
        onSend={() => {}}
        onStop={stop}
        busy={busy}
        sending={false}
        models={[]}
        modelKey=""
        editorRef={{ current: null }}
        selection={[]}
        nodes={[]}
        refNodes={[]}
        context={{ tokens: 0, window: 0 }}
        attachments={attachments}
        vision
        canvasInput={{
          action: busy ? "answer" : "send",
          next: hasDraft ? "待发文字" : "",
          onHold: hold,
          onRestore: restore,
        }}
      />
    );
  }
  try {
    for (const busy of [true, false]) {
      const view = await dom.mount(<Host busy={busy} hasDraft={!busy} />);
      try {
        await dom.click(view.container.querySelector('[aria-label="添加附件"]'));
        const buttons = [...dom.win.document.querySelectorAll("button")];
        if (busy) {
          expect(buttons.some((b) => b.textContent === "停止本轮")).toBe(true);
          await dom.click(buttons.find((b) => b.textContent === "留到下轮"));
          expect(hold).toHaveBeenCalledTimes(1);
        } else {
          expect(buttons.some((b) => b.textContent === "插入模型")).toBe(true);
          expect(buttons.some((b) => b.textContent === "插入技能")).toBe(true);
          await dom.click(buttons.find((b) => b.textContent?.startsWith("取回草稿")));
          expect(restore).toHaveBeenCalledTimes(1);
        }
      } finally {
        const editor =
          view.container.querySelector<TiptapEditorHTMLElement>('[role="textbox"]')?.editor;
        const cleanup =
          editor && !editor.isDestroyed
            ? new Promise<void>((resolve) => editor.once("unmount", () => resolve()))
            : undefined;
        await view.unmount();
        await cleanup;
      }
    }
  } finally {
    dom.restore();
  }
});
