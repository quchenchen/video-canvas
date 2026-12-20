import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import service from "@/utils/requests/service";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import {
  DirectorAgentContext,
  type DirectorAgentBridge,
  type ConversationProps,
} from "@/components/director/agent-context";
import {
  DirectorPromptBar,
  DirectorAgentButton,
  DirectorConversation,
} from "@/components/director/director-assistant";
import { DirectorStarters } from "@/components/director/director-starters";
import { ViewportHelp } from "@/components/director/viewport-help";
import { useDirectorAgent } from "@/components/director/use-director-agent";
import { useDirectorStore } from "@/store/director";
import { createDefaultScene } from "@/utils/director/scene";
import { isDirectorTypingTarget } from "@/components/director/keyboard-targets";

let dom: DomEnv;
const messages: string[] = [];
let saves = 0;
let canSend = true;
let view: Awaited<ReturnType<DomEnv["mount"]>> | null;
const store = () => useDirectorStore.getState();
function Conversation({ send, onClose, label }: ConversationProps) {
  return (
    <section aria-label="已展开">
      <button onClick={() => void send("再加一盏暖光")}>{label}</button>
      <button onClick={onClose}>收起</button>
    </section>
  );
}
function Harness() {
  const assistant = useDirectorAgent("director", "confirmed");
  return (
    <>
      <DirectorAgentButton agent={assistant} />
      <DirectorStarters onFill={assistant.fillPrompt} />
      <DirectorPromptBar agent={assistant} visible={!assistant.open} />
      <DirectorConversation agent={assistant} label="排练厅" drawer={false} width={380} />
    </>
  );
}
async function mount(overrides: Partial<DirectorAgentBridge> = {}) {
  const bridge: DirectorAgentBridge = {
    canvasId: "canvas",
    enabled: true,
    models: [{ key: "m", name: "m", vision: true, context_window: 5000 }],
    saveNow: async () => {
      saves++;
      return true;
    },
    Panel: Conversation,
    ctl: {
      send: async (message) => {
        messages.push(message);
        return canSend;
      },
      pending: null,
      busy: false,
      opening: false,
      openFailed: false,
      sending: false,
      session: null,
      activeRun: null,
    },
    ...overrides,
  };
  view = await dom.mount(
    <DirectorAgentContext.Provider value={bridge}>
      <Harness />
    </DirectorAgentContext.Provider>,
  );
  return view.container;
}
beforeEach(async () => {
  dom = await installStaticMotionDom();
  store().open("director", createDefaultScene(), { canvasId: "canvas" });
  messages.length = 0;
  saves = 0;
  canSend = true;
});
afterEach(async () => {
  // 弹层回焦可能排入异步 selectionchange，先让它在当前文档内完成。
  await dom.flush();
  await view?.unmount();
  view = null;
  store().reset();
  dom.restore();
});
test("发送前落盘，当前导演台和选择带入小镜；后续消息仍指向同一舞台", async () => {
  const scene = store().scene!;
  store().select(scene.characters[0].id);
  const root = await mount();
  const input = root.querySelector("input")!;
  await dom.type(input, "在人物左侧放一张桌子");
  expect(saves).toBe(0);
  await dom.click(root.querySelector('[aria-label="发送给小镜"]'));
  expect(saves).toBe(1);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('nodeId="director"');
  expect(messages[0]).toContain(scene.characters[0].id);
  expect(messages[0]).toContain("在人物左侧放一张桌子");
  const panel = root.querySelector('[aria-label="已展开"]')!;
  expect(isDirectorTypingTarget(panel.querySelector("button"))).toBe(true);
  await dom.click(panel.querySelector("button"));
  expect(messages[1]).toContain('nodeId="director"');
  expect(messages[1]).toContain("再加一盏暖光");
});
test("输入法确认候选不发送，接口失败后草稿保留，成功后才清空", async () => {
  const root = await mount();
  const input = root.querySelector("input")!;
  await dom.type(input, "切换暖光");
  const enter = (isComposing: boolean) =>
    dom.act(async () => {
      input.dispatchEvent(
        new dom.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }),
      );
    });
  await enter(true);
  expect(messages.length).toBe(0);
  canSend = false;
  await enter(false);
  expect(messages.length).toBe(1);
  expect(input.value).toBe("切换暖光");
  canSend = true;
  await enter(false);
  expect(messages.length).toBe(2);
  expect(input.value).toBe("");
});
test("只打开小镜不会清掉未记录的临时姿态，未处理前不能提交", async () => {
  const root = await mount();
  const id = store().scene!.characters[0].id;
  const pending = { [id]: { x: 2, yaw: 10, z: 5 } };
  await dom.act(async () => useDirectorStore.setState({ pending }));
  await dom.click(root.querySelector('[aria-label="打开小镜"]'));
  expect(store().pending).toEqual(pending);
  await dom.click(root.querySelector('[aria-label="已展开"] button'));
  expect(saves).toBe(0);
  expect(messages).toHaveLength(0);
});
test("无权限仍能看到原因，不创建请求", async () => {
  const root = await mount({ enabled: false });
  expect(root.textContent).toContain("权限");
  expect(root.querySelector("input")).toBeNull();
  expect(saves).toBe(0);
});
test("无可用模型有明确提示", async () => {
  const root = await mount({ models: [] });
  expect(root.textContent).toContain("模型");
  expect(root.querySelector("input")).toBeNull();
});
test("遇到画布保存失败或保存时已换舞台都保留原文，不向错误节点发送", async () => {
  let current = false;
  const root = await mount({
    saveNow: async () => {
      if (current) store().open("other", createDefaultScene());
      return current;
    },
  });
  const input = root.querySelector("input")!;
  await dom.type(input, "新增一个人物");
  const submit = root.querySelector('[aria-label="发送给小镜"]');
  await dom.click(submit);
  expect(input.value).toBe("新增一个人物");
  current = true;
  await dom.click(submit);
  expect(messages).toHaveLength(0);
});
test("小镜正在运行时入口拉开原会话，不用快捷输入打断当前提问", async () => {
  const root = await mount({
    ctl: {
      send: async () => {
        throw new Error("不能送出");
      },
      busy: true,
      opening: false,
      openFailed: false,
      sending: false,
      pending: null,
      session: null,
      activeRun: "r",
    },
  });
  expect(root.querySelector("input")).toBeNull();
  await dom.click(root.querySelector('[aria-label="打开小镜"]'));
  expect(root.querySelector('[aria-label="已展开"]')).not.toBeNull();
  expect(saves).toBe(0);
});
test("视口帮助按视角提供操作说明，打开帮助时不触发相机快捷键", async () => {
  view = await dom.mount(<ViewportHelp camera />);
  const trigger = view.container.querySelector('[aria-label="机位视角操作"]');
  expect(isDirectorTypingTarget(trigger)).toBe(true);
  expect(document.body.textContent).not.toContain("变焦");
  await dom.click(trigger);
  expect(document.body.textContent).toContain("变焦");
  expect(document.body.textContent).toContain("切回导演视角");
});
test("模型菜单等传送到编辑器外的浮层也不应触发相机键盘操作", () => {
  const el = document.createElement("div");
  el.setAttribute("data-slot", "popover-content");
  expect(isDirectorTypingTarget(el)).toBe(true);
});
test("场景灵感填到当前导演台，保留草稿，主动发送前没有请求", async () => {
  const root = await mount();
  const input = root.querySelector("input")!;
  await dom.type(input, "保留暖光。");
  await dom.click(root.querySelector('[aria-label="打开小镜"]'));
  await dom.click(root.querySelector('[aria-label="单人访谈"]'));
  await dom.click(root.querySelector('[aria-label="填入小镜"]'));
  expect(input.closest("[hidden]")).toBeNull();
  expect(input.value.startsWith("保留暖光。")).toBe(true);
  expect(input.value).toContain("受访者");
  expect(messages).toEqual([]);
  expect(saves).toBe(0);
  await dom.click(root.querySelector('[aria-label="发送给小镜"]'));
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('nodeId="director"');
  expect(messages[0]).toContain("受访者");
});

test("小镜不可用时展示复制提示词，避免把内容填到隐藏的输入框", async () => {
  const root = await mount({ models: [] });
  expect(root.querySelector('[aria-label="复制提示词"]')).not.toBeNull();
  expect(root.querySelector('[aria-label="填入小镜"]')).toBeNull();
  expect(messages).toEqual([]);
});

test("Sculta 搭建示例先放进草稿，显式发送时带当前导演台", async () => {
  const get = spyOn(service, "get").mockResolvedValue({ available: true, presets: [] });
  try {
    const root = await mount();
    await dom.click(root.querySelector('[aria-label="场景搭建示例"]'));
    const example = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Sculta"),
    );
    expect(example).toBeDefined();
    await dom.click(example);
    expect(messages).toEqual([]);
    expect(root.querySelector("input")?.value).toContain("Sculta");
    await dom.click(root.querySelector('[aria-label="发送给小镜"]'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('nodeId="director"');
    expect(messages[0]).toContain("Sculta");
    expect(messages[0]).not.toContain("尖拱门");
  } finally {
    get.mockRestore();
  }
});

test("只有在小镜示例菜单打开并确认服务支持后才显示自定义白模，填入时保留原始构图要求", async () => {
  const get = spyOn(service, "get").mockResolvedValue({
    available: true,
    customAvailable: true,
    presets: [],
  });
  try {
    const root = await mount();
    const input = root.querySelector("input")!;
    await dom.type(input, "保留右侧窗户。");
    expect(get).not.toHaveBeenCalled();
    await dom.click(root.querySelector('[aria-label="场景搭建示例"]'));
    const example = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("自定义白模"),
    );
    expect(example).toBeDefined();
    expect(get.mock.calls[0]?.[0]).toBe("/assets/sculta/status");
    await dom.click(example);
    expect(input.value).toContain("保留右侧窗户。");
    expect(input.value).toContain("尖拱门");
    expect(messages).toEqual([]);
    expect(saves).toBe(0);
  } finally {
    get.mockRestore();
  }
});

test("自定义白模和场景灵感之间切换只替换未编辑示例，不叠加冲突需求", async () => {
  const get = spyOn(service, "get").mockResolvedValue({
    available: true,
    customAvailable: true,
    presets: [],
  });
  try {
    const root = await mount();
    const input = root.querySelector("input")!;
    await dom.click(root.querySelector('[aria-label="场景搭建示例"]'));
    await dom.click(
      [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("自定义白模")),
    );
    expect(input.value).toContain("尖拱门");
    await dom.click(root.querySelector('[aria-label="填入小镜"]'));
    expect(input.value).toContain("正反打");
    expect(input.value).not.toContain("尖拱门");
    expect(messages).toEqual([]);
  } finally {
    get.mockRestore();
  }
});
