import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ReactFlowProvider } from "@xyflow/react";

import * as assetApi from "@/api/asset";
import { DirectorAssets } from "@/components/director/director-assets";
import { ScenePanel } from "@/components/director/scene-panel";
import { SnapshotPanel } from "@/components/director/snapshot-panel";
import { useDirectorStore } from "@/store/director";
import * as captureModule from "@/utils/director/capture";
import { createDefaultScene } from "@/utils/director/scene";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

const store = () => useDirectorStore.getState();
let dom: DomEnv;

beforeEach(async () => {
  dom = await installDom();
  store().reset();
});

afterEach(() => {
  store().reset();
  dom.restore();
});

const chooseFile = async (input: HTMLInputElement | null, file: File) => {
  if (!input) throw new Error("找不到文件输入框");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await dom.act(async () => {
    input.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
  });
};

const clickButtonText = async (root: ParentNode, text: string) => {
  const button = [...root.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  await dom.click(button);
};

describe("导演台异步上传绑定发起会话", () => {
  test("快照上传完成前切换到另一个导演台，不写入新会话", async () => {
    store().open("director-a", createDefaultScene());
    const camera = store().scene!.cameras[0];
    const capture = spyOn(captureModule, "captureDirectorFrame").mockResolvedValue(
      new Blob(["jpg"], { type: "image/jpeg" }),
    );
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
    const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
    try {
      const view = await dom.mount(
        <ReactFlowProvider>
          <SnapshotPanel nodeId="director-a" />
        </ReactFlowProvider>,
      );
      await clickButtonText(view.container, "抓取当前机位");
      await dom.flush();
      expect(upload).toHaveBeenCalledTimes(1);
      await view.unmount();
      store().open("director-b", createDefaultScene());
      pending.resolve({ id: "asset-a", url: "/files/a.jpg" } as never);
      await dom.flush();
      expect(store().extras.snapshots).toEqual([]);
      expect(store().assetUrls).toEqual({});
      expect(camera).toBeDefined();
    } finally {
      capture.mockRestore();
      upload.mockRestore();
    }
  });

  test("快照等待上传时删除了机位，完成后不保存非法快照", async () => {
    store().open("director-a", createDefaultScene());
    const cameraId = store().scene!.cameras[0].id;
    const capture = spyOn(captureModule, "captureDirectorFrame").mockResolvedValue(
      new Blob(["jpg"], { type: "image/jpeg" }),
    );
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
    const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
    const view = await dom.mount(
      <ReactFlowProvider>
        <SnapshotPanel nodeId="director-a" />
      </ReactFlowProvider>,
    );
    try {
      await clickButtonText(view.container, "抓取当前机位");
      await dom.flush();
      expect(upload).toHaveBeenCalledTimes(1);
      store().removeObject(cameraId);
      pending.resolve({ id: "asset-a", url: "/files/a.jpg" } as never);
      await dom.flush();
      expect(store().extras.snapshots).toEqual([]);
      expect(view.container.textContent).toContain("机位已删除");
    } finally {
      await view.unmount();
      capture.mockRestore();
      upload.mockRestore();
    }
  });

  test("背景图上传完成前切换导演台，不写入新会话", async () => {
    store().open("director-a", createDefaultScene());
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
    const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
    try {
      const view = await dom.mount(<ScenePanel />);
      await chooseFile(
        view.container.querySelector("input[type=file]"),
        new File(["bg"], "bg.png", { type: "image/png" }),
      );
      expect(upload).toHaveBeenCalledTimes(1);
      await view.unmount();
      store().open("director-b", createDefaultScene());
      pending.resolve({ id: "asset-bg", url: "/files/bg.png" } as never);
      await dom.flush();
      expect(store().extras.backdropAssetId).toBeUndefined();
      expect(store().assetUrls).toEqual({});
    } finally {
      upload.mockRestore();
    }
  });

  test("GLB 导入完成前切换导演台，不新增到新会话", async () => {
    store().open("director-a", createDefaultScene());
    store().setAssetTab("prop");
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
    const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
    try {
      const view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
      await chooseFile(
        view.container.querySelector("input[type=file]"),
        new File(["glb"], "chair.glb", { type: "model/gltf-binary" }),
      );
      expect(upload).toHaveBeenCalledTimes(1);
      await view.unmount();
      store().open("director-b", createDefaultScene());
      pending.resolve({ id: "asset-glb", url: "/files/chair.glb" } as never);
      await dom.flush();
      expect(store().scene!.props).toEqual([]);
      expect(store().assetUrls).toEqual({});
    } finally {
      upload.mockRestore();
    }
  });
});

/** 有非均匀节点变换的三角网格，局部 3×2×0.25 米，放大两倍后宽高深为 6×4×0.5。 */
function glbFixture(external = false) {
  const vertices = new Float32Array([0, 0, 0, 3, 0, 0, 0, 2, 0.25]);
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, scale: [2, 2, 2] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 0],
          max: [3, 2, 0.25],
        },
      ],
      bufferViews: [{ buffer: 0, byteLength: vertices.byteLength }],
      buffers: [
        {
          byteLength: vertices.byteLength,
          ...(external ? { uri: "https://example.invalid/external.bin" } : {}),
        },
      ],
    }),
  );
  const aligned = Math.ceil(json.byteLength / 4) * 4;
  const content = new Uint8Array(28 + aligned + vertices.byteLength);
  const header = new DataView(content.buffer);
  [0x46546c67, 2, content.length, aligned, 0x4e4f534a].forEach((v, i) =>
    header.setUint32(i * 4, v, true),
  );
  content.fill(32, 20, 20 + aligned);
  content.set(json, 20);
  header.setUint32(20 + aligned, vertices.byteLength, true);
  header.setUint32(24 + aligned, 0x004e4942, true);
  content.set(new Uint8Array(vertices.buffer), 28 + aligned);
  return new File([content], "wall.glb", { type: "model/gltf-binary" });
}

test("手动导入 GLB 保留模型的原始世界尺寸，保存和撤销重做时不再拉成单位立方体", async () => {
  store().open("director-a", createDefaultScene());
  store().setAssetTab("prop");
  const upload = spyOn(assetApi, "uploadAsset").mockResolvedValue({
    id: "wall",
    url: "/files/wall.glb",
  } as never);
  const view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
  try {
    await chooseFile(view.container.querySelector("input[type=file]"), glbFixture());
    expect(store().currentStage3D()?.props[0]).toMatchObject({
      size: [6, 4, 0.5],
      glbAssetId: "wall",
    });
    expect(store().past).toHaveLength(1);
    await dom.act(async () => store().undo());
    expect(store().scene?.props).toEqual([]);
    await dom.act(async () => store().redo());
    expect(store().currentStage3D()?.props[0]?.size).toEqual([6, 4, 0.5]);
  } finally {
    await view.unmount();
    upload.mockRestore();
  }
});

test("GLB 读尺寸时即使收到含外部资源的文件也不能发起网络请求或写入场景", async () => {
  store().open("director-a", createDefaultScene());
  store().setAssetTab("prop");
  const upload = spyOn(assetApi, "uploadAsset").mockResolvedValue({
    id: "wall",
    url: "/files/wall.glb",
  } as never);
  const view = await dom.mount(<DirectorAssets onCameraFromView={() => {}} />);
  const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应下载外部素材"));
  try {
    await chooseFile(view.container.querySelector("input[type=file]"), glbFixture(true));
    expect(fetch).not.toHaveBeenCalled();
    expect(store().scene?.props).toEqual([]);
    expect(view.container.textContent).toContain("GLB");
  } finally {
    fetch.mockRestore();
    await view.unmount();
    upload.mockRestore();
  }
});
