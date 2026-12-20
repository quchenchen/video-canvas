import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { isDirectorTypingTarget } from "@/components/director/keyboard-targets";
import { DirectorAssets } from "@/components/director/director-assets";
import { assetThumbs } from "@/utils/director/asset-thumbs";
import { ScenePanel } from "@/components/director/scene-panel";
import { useDirectorStore } from "@/store/director";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import { createDefaultScene } from "@/utils/director/scene";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";

const store = useDirectorStore.getState;
const model = {
  assetId: "9043847097527123123",
  url: "/signed/for-this-session",
  name: "室内布景",
  size: [6, 3, 4],
  preview: "data:image/png;base64,AAAA",
};
const available = {
  available: true,
  version: "0.4.7",
  reason: "",
  presets: [
    { id: "doorway", name: "门框", size: [2, 2, 1] },
    { id: "room", name: model.name, size: model.size },
    { id: "bench", name: "长椅", size: [2, 0.8, 0.6] },
  ],
};
function mockRequests() {
  const get = spyOn(service, "get").mockResolvedValue(available);
  const post = spyOn(service, "post").mockResolvedValue(model);
  const thumbs = spyOn(assetThumbs, "request").mockResolvedValue(null);
  return { get, post, thumbs };
}
let requests: ReturnType<typeof mockRequests>;
let dom: DomEnv;
let view: Awaited<ReturnType<DomEnv["mount"]>>;
const button = (name: string) =>
  [...view.container.querySelectorAll("button")].find((el) => el.textContent?.includes(name));
const click = async (name: string) => {
  const target = button(name);
  if (!target) throw Error("找不到按钮 " + name);
  await dom.click(target);
};
beforeEach(async () => {
  dom = await installStaticMotionDom();
  store().open("director-a", createDefaultScene());
  store().setAssetTab("prop");
  requests = mockRequests();
  view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
});
afterEach(async () => {
  await view.unmount();
  requests.get.mockRestore();
  requests.post.mockRestore();
  requests.thumbs.mockRestore();
  store().reset();
  dom.restore();
});

test("Sculta 按需发现预设，生成四视图后确认等比放入，整步撤销，只持久化素材编号", async () => {
  expect(requests.get).not.toHaveBeenCalled();
  await click("Sculta 白模");
  expect(requests.get.mock.calls[0]?.[0]).toBe("/assets/sculta/status");
  await click("室内布景");
  expect(requests.post).not.toHaveBeenCalled();
  await click("生成白模");
  expect(requests.post.mock.calls[0]?.slice(0, 2)).toEqual([
    "/assets/sculta/build",
    { presetId: "room" },
  ]);
  expect(view.container.querySelector('img[alt="室内布景四视图"]')?.getAttribute("src")).toBe(
    model.preview,
  );
  expect(view.container.textContent).toContain("已入库");
  expect(store().scene?.props).toHaveLength(0);
  await dom.type(view.container.querySelector('[aria-label="白模缩放比例"]'), "50");
  await click("放入场景");
  expect(store().scene?.props).toHaveLength(1);
  expect(store().assetUrls[model.assetId]).toBe(model.url);
  const stage = store().currentStage3D();
  expect(stage?.props[0]).toMatchObject({
    kind: "glb",
    label: model.name,
    glbAssetId: model.assetId,
    size: [3, 1.5, 2],
  });
  expect(JSON.stringify(stage)).not.toContain("signed");
  expect(JSON.stringify(stage)).not.toContain("base64");
  expect(button("放入场景")).toBeUndefined();
  await dom.act(async () => store().undo());
  expect(store().scene?.props).toEqual([]);
  await dom.act(async () => store().redo());
  expect(store().currentStage3D()?.props[0]?.size).toEqual([3, 1.5, 2]);
});

test("只读不请求；服务未启用时保留导入指引，允许重新检测", async () => {
  await view.unmount();
  useDirectorStore.setState({ readOnlyReason: "shared" });
  view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
  expect(button("Sculta 白模")?.disabled).toBe(true);
  expect(requests.get).not.toHaveBeenCalled();
  await view.unmount();
  useDirectorStore.setState({ readOnlyReason: null });
  requests.get.mockResolvedValueOnce({ available: false, reason: "未配置建模服务", presets: null });
  view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
  await click("Sculta 白模");
  expect(view.container.textContent).toContain("未配置建模服务");
  expect(view.container.textContent).toContain("导入 GLB");
  expect(button("生成白模")).toBeUndefined();
  await click("重新检测");
  expect(button("生成白模")).toBeDefined();
  expect(requests.post).not.toHaveBeenCalled();
});

test("生成失败可重试，取消后迟到的结果不能覆盖新预览", async () => {
  const pending = Promise.withResolvers<typeof model>();
  requests.post.mockRejectedValueOnce(new Error("建模失败")).mockReturnValueOnce(pending.promise);
  await click("Sculta 白模");
  await click("生成白模");
  expect(view.container.textContent).toContain("建模失败");
  await click("重新生成");
  const signal = requests.post.mock.calls[1]?.[2]?.signal;
  expect(signal?.aborted).toBe(false);
  await click("取消");
  expect(signal?.aborted).toBe(true);
  await click("生成白模");
  await dom.act(async () => {
    pending.resolve({ ...model, name: "旧模型" });
  });
  expect(view.container.textContent).not.toContain("旧模型");
  expect(store().scene?.props).toEqual([]);
  await click("放入场景");
  expect(store().scene?.props[0]?.name).toBe(model.name);
});

test("切换导演台时中止上一台的生成，旧回包不能进入新会话", async () => {
  const pending = Promise.withResolvers<typeof model>();
  requests.post.mockReturnValueOnce(pending.promise);
  await click("Sculta 白模");
  await click("生成白模");
  const signal = requests.post.mock.calls[0]?.[2]?.signal;
  await dom.act(async () => store().open("director-b", createDefaultScene()));
  expect(signal?.aborted).toBe(true);
  await dom.act(async () => {
    pending.resolve(model);
  });
  expect(button("放入场景")).toBeUndefined();
  expect(store().assetUrls).toEqual({});
  expect(store().scene?.props).toEqual([]);
});

test("切换侧栏仍保留已生成模型，切换会话清理预览，放置前复核道具上限", async () => {
  await click("Sculta 白模");
  await click("生成白模");
  await view.unmount();
  for (let i = 0; i < 30; i++) store().addObject("prop", { shape: "box" });
  view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
  expect(button("放入场景")?.disabled).toBe(true);
  expect(view.container.textContent).toContain("30");
  await dom.act(async () => store().undo());
  expect(button("放入场景")?.disabled).toBe(false);
  expect(requests.post).toHaveBeenCalledTimes(1);
  await dom.act(async () => store().open("director-b", createDefaultScene()));
  expect(button("放入场景")).toBeUndefined();
  expect(store().scene?.props).toEqual([]);
});

test("预设可用后引擎下线，直接提供重检入口，只显示一次导入提示", async () => {
  requests.post.mockRejectedValueOnce(
    new ApiError("当前服务未启用 Sculta，可先用内置道具或导入 GLB", 59001, 503),
  );
  await click("Sculta 白模");
  await click("生成白模");
  expect(button("重新检测")).toBeDefined();
  expect(button("重新生成")).toBeUndefined();
  expect(
    view.container.querySelector('[role="status"]')?.textContent?.match(/导入 GLB/g),
  ).toHaveLength(1);
  await click("重新检测");
  expect(button("生成白模")).toBeDefined();
  expect(requests.get).toHaveBeenCalledTimes(2);
});

test("服务返回的尺寸或预览不合法时不放置、不加载未知预览地址", async () => {
  requests.post
    .mockResolvedValueOnce({ ...model, size: [1, 0, 1] })
    .mockResolvedValueOnce({ ...model, preview: "https://example.invalid/image.png" });
  await click("Sculta 白模");
  await click("生成白模");
  expect(view.container.textContent).toContain("白模数据不完整");
  await click("重新生成");
  expect(view.container.querySelector("img")).toBeNull();
  expect(button("放入场景")).toBeUndefined();
  expect(store().scene?.props).toEqual([]);
});

test("从场景页打开同一资产面板，已有请求和预览不重复构建", async () => {
  await view.unmount();
  store().setAssetTab("character");
  let revealed = 0;
  view = await dom.mount(
    <>
      <DirectorAssets onCameraFromView={() => {}} />
      <ScenePanel
        onRevealAssets={() => {
          revealed++;
        }}
      />
    </>,
  );
  const invoke = view.container.querySelector(
    'fieldset button[aria-label="在资产中打开 Sculta 白模"]',
  );
  expect(invoke).not.toBeNull();
  await dom.click(invoke);
  expect(store().assetTab).toBe("prop");
  expect(revealed).toBe(1);
  expect(view.container.querySelectorAll('[aria-label="白模预设"]')).toHaveLength(1);
  await dom.click(invoke);
  expect(requests.get).toHaveBeenCalledTimes(1);
  await click("生成白模");
  await dom.click(invoke);
  expect(requests.post).toHaveBeenCalledTimes(1);
  expect(view.container.querySelectorAll('img[alt$="四视图"]')).toHaveLength(1);
});

test("全部物体按服务端名称搜索白模，分类内可再次筛选，输入搜索词不触发构建", async () => {
  const search = view.container.querySelector('input[placeholder="搜索素材"]');
  await dom.type(search, "长椅");
  const panel = view.container.querySelector('[aria-label="白模预设"]');
  expect(panel?.textContent).toContain("长椅");
  expect(panel?.textContent).not.toContain("门框");
  await click("Sculta 白模");
  expect(button("室内布景")).toBeDefined();
  await dom.type(search, "门");
  expect(button("室内布景")).toBeUndefined();
  expect(requests.get).toHaveBeenCalledTimes(1);
  expect(requests.post).not.toHaveBeenCalled();
  await click("生成白模");
  expect(requests.post.mock.calls[0]?.[1]).toEqual({ presetId: "doorway" });
});

test("人物资产按性别和设定过滤，缩略图对应骨骼姿态，放入后可调关节和撤销", async () => {
  await click("人物");
  expect(button("主持讲解")).toBeDefined();
  expect(button("坐姿访谈")).toBeDefined();
  expect(button("回眸")).toBeDefined();
  expect(button("抱臂对峙")).toBeDefined();
  expect(requests.thumbs).toHaveBeenCalledWith("character:male:talk");
  expect(requests.thumbs).toHaveBeenCalledWith("character:female:sit");
  await click("女性");
  const search = view.container.querySelector('input[placeholder="搜索素材"]');
  await dom.type(search, "访谈");
  expect(button("主持讲解")).toBeUndefined();
  await click("坐姿访谈");
  const actor = store().scene!.characters.at(-1)!;
  expect(actor.model).toBe("female");
  expect(actor.pose).toBe("sit");
  expect(actor.color).not.toBe(store().scene!.characters[0].color);
  expect(store().scene!.props).toHaveLength(0);
  expect(store().past).toHaveLength(1);
  await dom.act(async () => store().updateActorJoints(actor.id, { headYaw: 15 }));
  expect(store().currentStage3D()?.actors.at(-1)?.poseJoints?.headYaw).toBe(15);
  await dom.act(async () => {
    store().undo();
    store().undo();
  });
  expect(store().scene?.characters).toHaveLength(1);
  await dom.act(async () => store().redo());
  expect(store().scene?.characters.at(-1)?.pose).toBe("sit");
  expect(requests.get).not.toHaveBeenCalled();
  expect(requests.post).not.toHaveBeenCalled();
});

test("构建期间修改搜索词仍可取消，窄屏确认放置后只关闭一次资产抽屉", async () => {
  await view.unmount();
  let closed = 0;
  view = await dom.mount(
    <DirectorAssets
      onCameraFromView={() => {}}
      onClose={() => {
        closed++;
      }}
    />,
  );
  const pending = Promise.withResolvers<typeof model>();
  requests.post.mockReturnValueOnce(pending.promise);
  await click("Sculta 白模");
  await click("生成白模");
  const search = view.container.querySelector('input[placeholder="搜索素材"]');
  await dom.type(search, "无匹配项");
  await click("取消");
  expect(requests.post.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
  await dom.act(async () => {
    pending.resolve(model);
  });
  expect(closed).toBe(0);
  await dom.type(search, "室内");
  await click("生成白模");
  expect(closed).toBe(0);
  await click("放入场景");
  expect(closed).toBe(1);
  expect(store().scene?.props).toHaveLength(1);
});

test("Sculta 仅在服务明确支持时显示自定义，普通搜索与预设构建互不干扰", async () => {
  await click("Sculta 白模");
  expect(button("用小镜自定义")).toBeUndefined();
  await click("全部");
  requests.get.mockResolvedValueOnce({ ...available, customAvailable: true });
  const search = view.container.querySelector('input[placeholder="搜索素材"]');
  await dom.type(search, "门框");
  expect(button("用小镜自定义")).toBeUndefined();
  await click("Sculta 白模");
  expect(button("用小镜自定义")).toBeDefined();
  expect(requests.get).toHaveBeenCalledTimes(2);
  await click("门框");
  await click("生成白模");
  expect(requests.post.mock.calls[0]?.[1]).toEqual({ presetId: "doorway" });
  expect(button("用小镜自定义")).toBeUndefined();
});

test("自定义白模可改写为其他几何造型，只填文字，成功后才收起窄屏资产抽屉", async () => {
  await view.unmount();
  requests.get.mockResolvedValueOnce({ ...available, customAvailable: true });
  let closed = 0;
  let draft = "";
  let accept = false;
  view = await dom.mount(
    <DirectorAssets
      onCameraFromView={() => {}}
      onClose={() => closed++}
      onFillPrompt={(text) => {
        draft = text;
        return accept;
      }}
    />,
  );
  const { scene, extras } = store();
  await click("Sculta 白模");
  await click("用小镜自定义");
  const editor = view.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="自定义白模描述"]',
  )!;
  expect(editor.value).toContain("尖拱门");
  expect(view.container.textContent).toContain("几何");
  expect(draft).toBe("");
  await dom.type(editor, "   ");
  expect(button("填入小镜")?.disabled).toBe(true);
  await dom.type(editor, "用 Sculta 在入口放一个三角形屋顶的售票亭。");
  await click("填入小镜");
  expect(closed).toBe(0);
  expect(button("复制提示词")).toBeDefined();
  accept = true;
  await click("填入小镜");
  expect(draft).toBe("用 Sculta 在入口放一个三角形屋顶的售票亭。");
  expect(closed).toBe(1);
  expect(requests.post).not.toHaveBeenCalled();
  expect(store().scene).toBe(scene);
  expect(store().extras).toBe(extras);
});

test("小镜未就绪时复制改写的白模需求，不提交构建或写入场景", async () => {
  requests.get.mockResolvedValueOnce({ ...available, customAvailable: true });
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  await click("Sculta 白模");
  await click("用小镜自定义");
  expect(button("填入小镜")).toBeUndefined();
  const editor = view.container.querySelector('textarea[aria-label="自定义白模描述"]');
  await dom.type(editor, "用 Sculta 做一个双层圆形展台。");
  await click("复制提示词");
  expect(copied).toBe("用 Sculta 做一个双层圆形展台。");
  expect(requests.post).not.toHaveBeenCalled();
  expect(store().scene?.props).toHaveLength(0);
});

test("切换筛选暂时收起白模编辑，回来后保留当前台的草稿，空格键只操作当前按钮", async () => {
  requests.get.mockResolvedValueOnce({ ...available, customAvailable: true });
  await click("Sculta 白模");
  await click("用小镜自定义");
  const editor = () =>
    view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="自定义白模描述"]');
  const text = "用 Sculta 建一座带雨棚的双层车站。";
  await dom.type(editor(), text);
  const search = view.container.querySelector('input[placeholder="搜索素材"]');
  await dom.type(search, "长椅");
  expect(editor()).toBeNull();
  await dom.type(search, "");
  expect(editor()?.value).toBe(text);
  expect(isDirectorTypingTarget(button("用小镜自定义")!)).toBe(true);
  expect(requests.get).toHaveBeenCalledTimes(1);
  await dom.act(async () => store().open("new", createDefaultScene()));
  expect(view.container.textContent).not.toContain(text);
});
