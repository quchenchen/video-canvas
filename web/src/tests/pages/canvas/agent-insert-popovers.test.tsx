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

test("技能弹层底部可打开技能广场", async () => {
  const dom = await installStaticMotionDom();
  const { SkillPopover } = await import("@/pages/canvas/agent/skill-popover");
  const skills = spyOn(service, "get").mockResolvedValue([
    { name: "director", title: "无限画布总导演", description: "搭画布", source: "builtin" },
  ]);
  const onPick = mock(() => {});
  const onOpenPlaza = mock(() => {});
  try {
    const view = await dom.mount(<SkillPopover onPick={onPick} onOpenPlaza={onOpenPlaza} />);
    try {
      await dom.click(view.container.querySelector('[aria-label="插入技能"]'));
      await dom.flush();
      const entry = dom.win.document.querySelector('[aria-label="打开技能广场"]');
      expect(entry).not.toBeNull();
      await dom.click(entry);
      expect(onOpenPlaza).toHaveBeenCalledTimes(1);
      expect(onPick).not.toHaveBeenCalled();
      expect(dom.win.document.querySelector('[data-slot="popover-content"][data-open]')).toBeNull();
    } finally {
      await view.unmount();
    }
  } finally {
    skills.mockRestore();
    dom.restore();
  }
});
