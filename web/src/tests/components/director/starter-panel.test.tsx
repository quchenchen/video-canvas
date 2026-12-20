import { afterEach, beforeEach, expect, test } from "bun:test";
import { isDirectorTypingTarget } from "@/components/director/keyboard-targets";
import { DirectorStarters } from "@/components/director/director-starters";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import { useDirectorStore } from "@/store/director";
import { createDefaultScene } from "@/utils/director/scene";

const store = useDirectorStore.getState;
let dom: DomEnv;
let view: Awaited<ReturnType<DomEnv["mount"]>> | undefined;
beforeEach(async () => {
  dom = await installStaticMotionDom();
  store().open("d", createDefaultScene());
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  store().reset();
  dom.restore();
});

test("已有场景也能查看和切换示例，只在填入成功后收起抽屉，不改舞台或备注", async () => {
  store().updateExtras({ scenePrompt: "保留室内布景" });
  const { scene, extras } = store();
  let accepted = false;
  let closed = 0;
  let draft = "";
  view = await dom.mount(
    <DirectorStarters
      onFill={(text) => {
        draft = text;
        return accepted;
      }}
      onClose={() => closed++}
    />,
  );
  const root = view.container;
  expect(root.textContent).toContain("场景灵感");
  expect(root.textContent).not.toContain("快速布景");
  expect(root.textContent).toContain("正反打");
  await dom.click(root.querySelector('[aria-label="单人访谈"]'));
  expect(root.textContent).toContain("受访者");
  await dom.click(root.querySelector('[aria-label="产品静物"]'));
  expect(root.textContent).toContain("展台");
  expect(draft).toBe("");
  const fill = root.querySelector('[aria-label="填入小镜"]');
  expect(isDirectorTypingTarget(fill)).toBe(true);
  await dom.click(fill);
  expect(closed).toBe(0);
  expect(root.querySelector('[aria-label="复制提示词"]')).not.toBeNull();
  accepted = true;
  await dom.click(fill);
  expect(closed).toBe(1);
  expect(draft).toContain("俯拍");
  expect(store().scene).toBe(scene);
  expect(store().extras).toBe(extras);
});

test("没有快捷输入时可以复制当前示例，不自动收起或写入场景", async () => {
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  const { scene } = store();
  view = await dom.mount(<DirectorStarters />);
  const root = view.container;
  expect(root.querySelector('[aria-label="填入小镜"]')).toBeNull();
  await dom.click(root.querySelector('[aria-label="复制提示词"]'));
  expect(copied).toContain("正反打");
  expect(store().scene).toBe(scene);
});

test("只读导演台没有布景操作", async () => {
  useDirectorStore.setState({ readOnlyReason: "shared" });
  view = await dom.mount(<DirectorStarters onFill={() => true} />);
  expect(view.container.querySelector("button")).toBeNull();
});
