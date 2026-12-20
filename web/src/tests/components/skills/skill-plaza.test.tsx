import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";
import { useModelsStore } from "@/store/models";
import { getCurrentUserId } from "@/utils/storage/user-id";
import { readSkillDelivery, acknowledgeSkillDelivery } from "@/store/skill-mount";
import { defaultCapabilities } from "@/utils/admin/model-template";

const sample = [
  {
    name: "sculta-3d",
    title: "3D 导演台布景",
    source: "builtin",
    description: "白模",
    tags: ["影视", "3D"],
  },
  {
    name: "character-casting-turnaround",
    title: "角色选角与三视图一致性定妆",
    description: "定妆",
    source: "builtin",
    tags: ["影视", "角色"],
  },
  {
    name: "director",
    title: "无限画布总导演",
    description: "画布",
    source: "builtin",
    tags: ["工作流"],
  },
  {
    name: "canvas-asset-wiring-auditor",
    title: "画布资产巡检",
    description: "巡检",
    source: "builtin",
    tags: ["工作流"],
  },
  {
    name: "custom-flow",
    title: "团队流程",
    description: "内部任务流程",
    source: "imported",
    tags: ["排片"],
  },
];
let dom: DomEnv;
let modelsBefore: ReturnType<typeof useModelsStore.getState>;
function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}
beforeEach(async () => {
  dom = await installStaticMotionDom();
  modelsBefore = useModelsStore.getState();
  useModelsStore.setState({ byKind: {} });
  localStorage.setItem("video_design_token", "mock." + btoa(JSON.stringify({ user_id: 35 })) + ".");
  expect(getCurrentUserId()).toBe("35");
});
afterEach(() => {
  for (const id of ["personal", "cc", "ff", "empty", "one", "shared1", "broken"]) {
    const d = readSkillDelivery(id);
    if (d) acknowledgeSkillDelivery(d);
  }
  useModelsStore.setState(modelsBefore, true);
  dom.restore();
});
async function mount(start = "/skills", fail = false, models = true, ark = false) {
  const { default: Skills } = await import("@/pages/skills");
  const { default: Pick } = await import("@/pages/skills/choose-canvas");
  const get = spyOn(service, "get").mockImplementation((async (
    url: string,
    query?: { kind?: string },
  ) => {
    if (url === "/agent/skills") {
      if (fail) {
        fail = false;
        throw Error("offline");
      }
      return sample;
    }
    if (url === "/agent/models") return models ? [{ key: "assistant", label: "个人" }] : [];
    if (url === "/canvas")
      return {
        list: [
          { id: "cc", title: "雨夜" },
          { id: "empty", title: "有内容但无导演台" },
          { id: "one", title: "一台" },
          { id: "broken", title: "信息不完整" },
        ],
        total: 4,
      };
    if (url === "/canvas/empty")
      return {
        id: "empty",
        revision: 5,
        payload_json: {
          nodes: [{ id: "t1", type: "canvas", data: { kind: "script" } }],
          edges: [],
        },
      };
    if (url === "/canvas/one")
      return {
        id: "one",
        revision: 5,
        payload_json: {
          nodes: [{ id: "stage-1", type: "canvas", data: { kind: "director", label: "一号棚" } }],
          edges: [],
        },
      };
    if (url === "/canvas/broken") return { id: "broken", revision: 4 };
    if (url === "/canvas/shared1/collaboration")
      return {
        role: "editor",
        canGenerate: true,
        epoch: 2,
        canvas: { id: "shared1", revision: 5, payload_json: { nodes: [], edges: [] } },
      };
    if (url === "/canvas/shared")
      return {
        list: [
          { id: "dd", title: "仅浏览", role: "viewer" },
          { id: "ee", title: "不能生成", role: "editor" },
          { id: "shared1", title: "可生成的共享画布", role: "editor" },
        ],
        total: 2,
      };
    if (url === "/canvas/cc")
      return {
        id: "cc",
        payload_json: {
          nodes: [
            { id: "dir-a", type: "canvas", data: { kind: "director", label: "车站" } },
            { id: "dir-b", type: "canvas", data: { kind: "director", label: "候车室" } },
            { id: "1", type: "canvas", data: { kind: "image", label: "站牌" } },
          ],
          edges: [],
        },
      };
    if (url === "/canvas/ee/collaboration")
      return { role: "editor", canGenerate: false, canvas: { id: "ee" } };
    if (url === "/models") {
      const video = query?.kind === "video";
      const kind = video ? "video" : "image";
      const model = {
        key: video ? "vid" : "img",
        kind,
        label: video ? "运镜" : "生图",
        pricing: { billing: "per_call", unit: 1 },
        capabilities: defaultCapabilities(kind),
      };
      if (!ark) return [model];
      const weak = defaultCapabilities(kind);
      weak.refs.image = { ...weak.refs.image, max: 1 };
      return [
        model,
        {
          ...model,
          key: "weak",
          label: video ? "Seedance 2.5" : "Seedream 5.5",
          capabilities: weak,
        },
        {
          ...model,
          key: video ? "doubao-seedance-2-6-261215" : "studio",
          label: video ? "影棚线路" : "Seedream 5.5 标准版",
        },
      ];
    }
    throw Error("unexpected: " + url);
  }) as never);
  const post = spyOn(service, "post").mockResolvedValue({
    id: "ff",
    payload_json: { nodes: [], edges: [] },
  } as never);
  const popup = spyOn(window, "open").mockReturnValue(null);
  const v = await dom.mount(
    <MemoryRouter initialEntries={[start]}>
      <LocationProbe />
      <Routes>
        <Route path="/skills" element={<Skills />} />
        <Route path="/skills/:kind/:name" element={<Skills />} />
        <Route path="/skills/choose-canvas" element={<Pick />} />
        <Route path="*" element={<div>目的地</div>} />
      </Routes>
    </MemoryRouter>,
  );
  await dom.flush();
  return {
    v,
    get,
    post,
    el: (q: string) => v.container.querySelector(q),
    click: async (q: string) => {
      const b = v.container.querySelector(q);
      expect(b).toBeTruthy();
      await dom.click(b);
      await dom.flush();
    },
    path: () => v.container.querySelector('[data-testid="location"]')?.textContent,
    close: async () => {
      await v.unmount();
      popup.mockRestore();
      get.mockRestore();
      post.mockRestore();
    },
  };
}
test("独立广场能搜团队标签，返回恢复条件，示例仅放入小镜，不创建画布", async () => {
  const m = await mount();
  try {
    expect(m.el('[role="dialog"]')).toBeNull();
    expect(m.el('a[href="/assistant"]')?.textContent?.trim()).toBe("打开小镜");
    expect(m.v.container.textContent).toContain("从一句人物设定到角色三视图");
    await dom.type(m.el('[aria-label="搜索技能"]'), "排片");
    await m.click('[data-detail="custom-flow"]');
    expect(m.path()).toBe("/skills/skill/custom-flow");
    expect(m.v.container.textContent).toContain("内部任务流程");
    await m.click('[aria-label="返回技能广场"]');
    expect((m.el("input") as HTMLInputElement).value).toBe("排片");
    await m.click('[aria-label="清除搜索"]');
    await m.click('[data-testid="feature-use"]');
    expect(m.path()).toBe("/assistant");
    const received = readSkillDelivery("personal")?.delivery;
    expect(received?.skills.map((s) => s.name)).toEqual(["character-casting-turnaround"]);
    expect(received?.text).toContain("守塔人");
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    await m.close();
  }
});
test("目录失败可重试，Agent 缺模型时仍可用模板", async () => {
  const m = await mount("/skills", true, false);
  try {
    await m.click('[data-testid="retry-catalog"]');
    expect(m.v.container.textContent).toContain("团队流程");
    expect(m.el('[data-use="character-casting-turnaround"]')?.hasAttribute("disabled")).toBe(true);
    expect(m.el('[data-use="forest-product"]')?.hasAttribute("disabled")).toBe(false);
  } finally {
    await m.close();
  }
});
test("工作流选择时校验协作生成权限，巡检不允许新建空画布", async () => {
  const m = await mount();
  try {
    await m.click('[data-use="canvas-asset-wiring-auditor"]');
    expect(m.path()).toBe("/skills/choose-canvas");
    expect(m.el('[data-testid="new-canvas"]')).toBeNull();
    await m.click('[data-testid="shared-toggle"]');
    expect(m.el('[data-target="dd"]')?.hasAttribute("disabled")).toBe(true);
    await m.click('[data-target="ee"]');
    expect(m.v.container.textContent).toContain("生成权限");
    expect(m.path()).toBe("/skills/choose-canvas");
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    await m.close();
  }
});
test("旧白模链接从导演台进入，可在多台画布指定节点，不交给小镜", async () => {
  const m = await mount("/skills/skill/sculta-3d");
  try {
    expect(m.v.container.textContent).toContain("3D 导演台");
    expect(m.v.container.textContent).not.toContain("在小镜中使用");
    await m.click('[data-testid="use-skill"]');
    expect(m.path()).toBe("/skills/choose-canvas");
    await m.click('[data-target="cc"]');
    expect(m.v.container.textContent).toContain("候车室");
    expect(m.v.container.textContent).not.toContain("站牌");
    expect(readSkillDelivery("cc")).toBeNull();
    await m.click('[data-director="dir-b"]');
    expect(m.path()).toBe("/canvas/cc");
    expect(readSkillDelivery("cc")?.delivery.directorNodeId).toBe("dir-b");
    expect(readSkillDelivery("personal")).toBeNull();
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    await m.close();
  }
});
test("白模选定现有画布，缺导演台就原地建，单台直达，不新建第二张画布", async () => {
  for (const id of ["empty", "one", "shared1"]) {
    const m = await mount("/skills/workflow/sculta-3d");
    try {
      await m.click('[data-testid="use-skill"]');
      if (id === "shared1") await m.click('[data-testid="shared-toggle"]');
      await m.click('[data-target="' + id + '"]');
      expect(m.path()).toBe("/canvas/" + id + (id === "shared1" ? "/collaboration" : ""));
      const transfer = readSkillDelivery(id)!;
      expect(transfer.delivery.directorNodeId).toBeTruthy();
      if (id === "one") {
        expect(transfer.delivery.directorNodeId).toBe("stage-1");
        expect(transfer.delivery.createDirectorIfMissing).toBeUndefined();
      } else expect(transfer.delivery.createDirectorIfMissing).toBe(true);
      if (id === "shared1")
        expect(
          m.get.mock.calls.find(([u]) => String(u).endsWith("shared1/collaboration"))?.[1],
        ).toBeUndefined();
      expect(m.post).not.toHaveBeenCalled();
      acknowledgeSkillDelivery(transfer);
    } finally {
      await m.close();
    }
  }
});
test("画布缺失图谱时不能误判断成空画布并创建导演台", async () => {
  const m = await mount("/skills/workflow/sculta-3d");
  try {
    await m.click('[data-testid="use-skill"]');
    await m.click('[data-target="broken"]');
    expect(m.path()).toBe("/skills/choose-canvas");
    expect(m.el('[role="alert"]')?.textContent).toContain("画布内容");
    expect(readSkillDelivery("broken")).toBeNull();
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    await m.close();
  }
});
test("白模新建画布需确认，首个版本就有一个可用的导演台节点", async () => {
  const m = await mount("/skills?type=workflow");
  try {
    await m.click('[data-use="sculta-3d"]');
    expect(m.el('[data-testid="new-canvas"]')?.textContent).toContain("导演台");
    expect(m.post).not.toHaveBeenCalled();
    await m.click('[data-testid="new-canvas"]');
    expect(m.post).toHaveBeenCalledTimes(1);
    const body = m.post.mock.calls[0][1] as {
      payload_json: { nodes: { id: string; data: { kind: string; scene: unknown } }[] };
    };
    const nodes = body.payload_json.nodes;
    expect(nodes.length).toBe(1);
    expect(nodes[0].data.kind).toBe("director");
    expect(nodes[0].data.scene).toBeTruthy();
    expect(readSkillDelivery("ff")?.delivery.directorNodeId).toBe(nodes[0].id);
  } finally {
    await m.close();
  }
});
test("明确点新建才创建画布，窗口被拦时只投递给新画布", async () => {
  const m = await mount();
  try {
    await m.click('[data-use="director"]');
    expect(m.post).not.toHaveBeenCalled();
    await m.click('[data-testid="new-canvas"]');
    expect(m.post).toHaveBeenCalledTimes(1);
    expect(m.path()).toBe("/canvas/ff");
    expect(readSkillDelivery("ff")?.delivery.skills[0]?.name).toBe("director");
    expect(readSkillDelivery("cc")).toBeNull();
  } finally {
    await m.close();
  }
});
test("返回广场后独立套用定妆模板不会带入之前给画布的文字", async () => {
  const { stageSkillDestination, stagedSkillDestination, clearSkillDestination } =
    await import("@/store/skill-destination");
  const skills = [{ name: "character-casting-turnaround", title: "定妆" }];
  stageSkillDestination({ skills, text: "上一张画布专用草稿" });
  const m = await mount("/skills/image/costume-plate");
  try {
    expect((m.el("textarea") as HTMLTextAreaElement).value).toContain("海岛守塔人");
    expect(stagedSkillDestination()?.text).toBe("上一张画布专用草稿");
  } finally {
    clearSkillDestination(stagedSkillDestination());
    await m.close();
  }
  stageSkillDestination({ skills, text: "红发短发，戴银色耳环" }, "image");
  const n = await mount("/skills/image/costume-plate");
  try {
    expect((n.el("textarea") as HTMLTextAreaElement).value).toContain("银色耳环");
    expect((n.el("textarea") as HTMLTextAreaElement).value).toContain("背面");
    expect(stagedSkillDestination()).toBeNull();
  } finally {
    clearSkillDestination(stagedSkillDestination("image"));
    await n.close();
  }
});
test("视频策略可按模型能力先选画幅，确认前不改创作页参数，首尾帧不用故事版", async () => {
  const { useComposerStore } = await import("@/store/composer");
  const before = useComposerStore.getState();
  const m = await mount("/skills/video/desert-motion");
  try {
    expect(m.v.container.textContent).not.toContain("故事版");
    await m.click("summary");
    const wide = Array.from(m.v.container.querySelectorAll('[role="radio"]')).find(
      (b) => b.textContent === "16:9",
    );
    expect(wide).toBeTruthy();
    await dom.click(wide!);
    expect(useComposerStore.getState().paramsByModel).toBe(before.paramsByModel);
    await m.click('[data-testid="apply-recipe"]');
    expect(useComposerStore.getState().paramsByModel.vid).toMatchObject({
      op: "i2v",
      aspect_ratio: "16:9",
    });
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    useComposerStore.setState(before, true);
    await m.close();
  }
});
test("图片模板不覆盖原草稿和参考素材，也不自动提交", async () => {
  const { useComposerStore } = await import("@/store/composer");
  const initial = useComposerStore.getState();
  useComposerStore.setState({
    text: "这一句要保留",
    refs: [{ id: "keep", kind: "image", name: "商品照", assetId: "12", status: "done" }],
  });
  const m = await mount("/skills/image/forest-product");
  try {
    await m.click('[data-testid="apply-recipe"]');
    expect(m.path()).toBe("/");
    const s = useComposerStore.getState();
    expect(s.text).toContain("这一句要保留");
    expect(s.text).toContain("香水");
    expect(s.refs[0].id).toBe("keep");
    expect(s.paramsByModel.img?.op).toBe("i2i");
    expect(m.post).not.toHaveBeenCalled();
  } finally {
    useComposerStore.setState(initial, true);
    await m.close();
  }
});

for (const [id, kind, op, imageCount, family] of [
  ["cloud-sword", "video", "i2v", 1, "Seedance"],
  ["last-train", "video", "i2v", 2, "Seedance"],
  ["wedding-key", "video", "t2v", 0, "Seedance"],
  ["commuter-cup", "video", "omni", 2, "Seedance"],
  ["lantern-poster", "image", "t2i", 0, "Seedream"],
  ["salt-lake-vertical", "image", "i2i", 1, "Seedream"],
  ["noodle-shop-pair", "image", "i2i", 2, "Seedream"],
] as const)
  test("方舟案例只带入草稿并保留生成方式和参考数量 · " + id, async () => {
    const { useComposerStore } = await import("@/store/composer");
    const before = useComposerStore.getState();
    const m = await mount("/skills/" + kind + "/" + id);
    try {
      expect(m.v.container.textContent).toContain(family);
      if (op !== "omni") expect(m.v.container.textContent).not.toContain("故事版");
      expect(useComposerStore.getState().recipe).toBe(before.recipe);
      await m.click('[data-testid="apply-recipe"]');
      const state = useComposerStore.getState();
      expect(state.mode).toBe(kind);
      expect(state.recipe).toMatchObject({ op, imageCount });
      if (id === "salt-lake-vertical") expect(state.paramsByModel.img.aspect_ratio).toBe("9:16");
      expect(state.text.trim().length).toBeGreaterThan(40);
      expect(state.text).not.toContain(family);
      expect(m.post).not.toHaveBeenCalled();
    } finally {
      useComposerStore.setState(before, true);
      await m.close();
    }
  });

for (const [path, modelKey] of [
  ["video/last-train", "doubao-seedance-2-6-261215"],
  ["image/noodle-shop-pair", "studio"],
] as const) {
  test("只有满足双图要求的方舟型号才可推荐 · " + path, async () => {
    const { useComposerStore } = await import("@/store/composer");
    const before = useComposerStore.getState();
    const m = await mount("/skills/" + path, false, true, true);
    try {
      const select = m.v.container.querySelector<HTMLSelectElement>("select");
      expect(select?.value).toBe(modelKey);
      expect(select?.querySelector('option[value="weak"]')).toBeNull();
      await m.click('[data-testid="apply-recipe"]');
      expect(useComposerStore.getState().recipe?.modelKey).toBe(modelKey);
      expect(m.post).not.toHaveBeenCalled();
    } finally {
      useComposerStore.setState(before, true);
      await m.close();
    }
  });
}

test("小镜、画布和导演台可使用同一显示名，技能去向只取决于工作台类型", async () => {
  for (const [kind, id, expected] of [
    ["personal", "director", "选择画布"],
    ["editor", "director", "带回小镜"],
    ["personal", "sculta-3d", "选择导演台"],
    ["director", "sculta-3d", "带回小镜"],
  ] as const) {
    dom.win.sessionStorage.setItem(
      "video-canvas:skill-origin",
      JSON.stringify({
        id: "skill-reply",
        user: "35",
        expires: Date.now() + 60000,
        kind,
        label: "小镜",
      }),
    );
    const m = await mount("/skills/workflow/" + id);
    try {
      expect(m.v.container.textContent).toContain("来自小镜");
      expect(m.el('[data-testid="use-skill"]')?.textContent?.trim()).toBe(expected);
      if (kind === "personal") {
        await m.click('[data-testid="use-skill"]');
        expect(m.path()).toBe("/skills/choose-canvas");
        expect(readSkillDelivery("personal")).toBeNull();
      }
    } finally {
      await m.close();
      dom.win.sessionStorage.removeItem("video-canvas:skill-origin");
    }
  }
});

test("旧标签页或缺少来源名称时保留原输入框，未知工作流上下文要求选画布", async () => {
  for (const [source, expected] of [
    [{ label: "旧会话" }, "选择画布"],
    [{ kind: "editor", label: "" }, "带回原对话"],
  ] as const) {
    dom.win.sessionStorage.setItem(
      "video-canvas:skill-origin",
      JSON.stringify({ id: "old", user: "35", expires: Date.now() + 60000, ...source }),
    );
    const m = await mount("/skills/workflow/director");
    try {
      expect(m.v.container.textContent).toContain("来自原对话");
      expect(m.el('[data-testid="use-skill"]')?.textContent?.trim()).toBe(expected);
    } finally {
      await m.close();
      dom.win.sessionStorage.removeItem("video-canvas:skill-origin");
    }
  }
});
