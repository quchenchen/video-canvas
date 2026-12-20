import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ReactFlowProvider, useReactFlow, useStoreApi } from "@xyflow/react";
import { useEffect } from "react";

import * as assetApi from "@/api/asset";
import { NodeExtensionsProvider, type NodeExtensions } from "@/components/canvas-editor/extensions";
import { useDirectorSync } from "@/components/director/use-director-sync";
import { useDirectorStore } from "@/store/director";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import type { CanvasNode, Stage3DState } from "@/types";
import * as renderModule from "@/utils/director/render";
import { createDefaultScene } from "@/utils/director/scene";
import { migrateDirectorScene } from "@/utils/stage3d/migrate";

const director = () => useDirectorStore.getState();
let dom: DomEnv;

beforeEach(async () => {
  dom = await installDom();
  director().reset();
});
afterEach(() => {
  director().reset();
  dom.restore();
});

/** 在 ReactFlow 的真实节点上分别模拟小镜补丁和协作适配器的更新。 */
async function workspace({
  initial = migrateDirectorScene(createDefaultScene()),
  readOnly = false,
  extensions = {},
}: { initial?: Stage3DState; readOnly?: boolean; extensions?: NodeExtensions } = {}) {
  const id = "director";
  director().open(id, { stage3d: initial, readOnly });
  let controls!: ReturnType<typeof useDirectorSync>;
  let flow!: ReturnType<typeof useReactFlow<CanvasNode>>;
  function Editor() {
    const store = useStoreApi<CanvasNode>();
    if (!store.getState().hasDefaultNodes) store.setState({ hasDefaultNodes: true });
    const api = useReactFlow<CanvasNode>();
    const sync = useDirectorSync(id);
    useEffect(() => {
      controls = sync;
      flow = api;
    }, [sync, api]);
    return null;
  }
  const view = await dom.mount(
    <ReactFlowProvider
      initialNodes={[
        {
          id,
          type: "canvas",
          position: { x: 0, y: 0 },
          data: { kind: "director", label: "导演台", stage3d: initial },
        },
      ]}
    >
      <NodeExtensionsProvider value={extensions}>
        <Editor />
      </NodeExtensionsProvider>
    </ReactFlowProvider>,
  );
  return {
    initial,
    unmount: view.unmount,
    status: () => controls.status,
    restoreRemote: () => controls.restoreRemote(),
    read: () => flow.getNode(id)?.data.stage3d,
    receive: (stage3d: Stage3DState) => dom.act(async () => flow.updateNodeData(id, { stage3d })),
    remove: () => dom.act(async () => flow.setNodes([])),
    finish: async () => {
      let result = false;
      await dom.act(async () => {
        result = controls.finish(director().scene!);
      });
      return result;
    },
  };
}

describe("全屏导演台与小镜同步", () => {
  test("小镜的 v2 道具、灯光和时长更新立即出现在干净的导演台", async () => {
    const view = await workspace();
    try {
      await view.receive({
        ...view.initial,
        duration: 8,
        lightingPreset: "golden",
        props: [
          {
            id: "desk",
            label: "书桌",
            kind: "desk",
            position: [0, 0, 1],
            rotation: [0, 0, 0],
            size: [1, 1, 1],
            color: "#888888",
          },
        ],
      });
      expect(director().scene?.props[0]?.name).toBe("书桌");
      expect(director().extras.lightingPreset).toBe("golden");
      expect(director().scene?.duration).toBe(8);
      expect(view.status()).toBe("confirmed");
    } finally {
      await view.unmount();
    }
  });

  test("本地草稿与远端更新冲突时关闭不会把旧内容写回去", async () => {
    const view = await workspace();
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
      const remote: Stage3DState = { ...view.initial, duration: 8 };
      await view.receive(remote);
      expect(view.status()).toBe("conflict");
      expect(director().extras.lightingPreset).toBe("cyber");
      expect(await view.finish()).toBe(false);
      expect(view.read()).toEqual(remote);
      expect(render).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      render.mockRestore();
    }
  });

  test("冲突后撤销本地改动可恢复远端版本，防抖不再覆盖", async () => {
    const view = await workspace();
    try {
      await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
      const remote: Stage3DState = { ...view.initial, duration: 8 };
      await view.receive(remote);
      expect(view.status()).toBe("conflict");
      await dom.act(async () => director().undo());
      expect(director().scene?.duration).toBe(8);
      expect(view.status()).toBe("confirmed");
      expect(view.read()).toEqual(remote);
    } finally {
      await view.unmount();
    }
  });

  test("只有真实冲突才允许主动载入最新远端版本", async () => {
    const view = await workspace();
    try {
      await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
      expect(view.restoreRemote()).toBe(false);
      expect(director().extras.lightingPreset).toBe("cyber");
      await view.receive({ ...view.initial, duration: 8 });
      await view.receive({ ...view.initial, duration: 9 });
      expect(view.status()).toBe("conflict");
      await dom.act(async () => {
        expect(view.restoreRemote()).toBe(true);
      });
      expect(view.status()).toBe("confirmed");
      expect(director().scene?.duration).toBe(9);
      expect(director().extras.lightingPreset).toBeUndefined();
      expect(director().past).toHaveLength(0);
      expect(view.restoreRemote()).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  test("节点删除后不允许从过期冲突视图恢复", async () => {
    const view = await workspace();
    try {
      await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
      await view.receive({ ...view.initial, duration: 8 });
      await view.remove();
      expect(view.restoreRemote()).toBe(false);
      expect(view.read()).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  test("防抖窗口内立即关闭也要拒绝超限的本地修改", async () => {
    const view = await workspace();
    try {
      await dom.act(async () => director().updateExtras({ scenePrompt: "超".repeat(90000) }));
      expect(await view.finish()).toBe(false);
      expect(view.status()).toBe("too-large");
      expect(view.read()).toEqual(view.initial);
    } finally {
      director().close();
      await view.unmount();
    }
  });

  test("旧 v2 机位缺少 keys，仅调整灯光落盘时写入空数组并保留原机位、素材和备注", async () => {
    const initial = migrateDirectorScene(createDefaultScene());
    const camera = initial.cameras[0];
    delete camera.keys;
    camera.linkedNodeId = "image-editor";
    camera.lastCaptureAssetId = "405";
    initial.scenePrompt = "保留雨夜街道";
    initial.backdropAssetId = "406";
    initial.thumb = { assetId: "407", url: "/files/preview.jpg" };
    const original = structuredClone(initial);
    const view = await workspace({ initial });
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      expect(view.read()).toEqual(original);
      await dom.act(async () => director().updateExtras({ lightingPreset: "golden" }));
      expect(await view.finish()).toBe(true);
      const saved = JSON.parse(JSON.stringify(view.read()));
      expect(saved.cameras[0].keys).toEqual([]);
      expect(saved).toEqual({
        ...original,
        lightingPreset: "golden",
        cameras: [{ ...original.cameras[0], keys: [] }],
      });
      expect(initial).toEqual(original);
    } finally {
      render.mockRestore();
      await view.unmount();
    }
  });

  test("两台机位分别保留已记录与空关键帧，删除最后一帧后也保存空数组", async () => {
    const initial = migrateDirectorScene(createDefaultScene());
    const first = initial.cameras[0];
    const key = {
      t: 1.5,
      x: 2,
      y: 1.4,
      z: 3,
      yaw: 12,
      pitch: -6,
      fov: 55,
      ease: "linear" as const,
    };
    first.keys = [key];
    initial.cameras.push({ ...first, id: "side", label: "侧机位", keys: [] });
    const view = await workspace({ initial });
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      await dom.act(async () => director().updateExtras({ showGrid: false }));
      expect(await view.finish()).toBe(true);
      const saved = JSON.parse(JSON.stringify(view.read()));
      expect(saved.cameras[0].keys).toEqual([key]);
      expect(saved.cameras[1].keys).toEqual([]);
      await dom.act(async () => {
        director().selectKey({ id: first.id, t: key.t });
        director().deleteSelectedKey();
      });
      expect(await view.finish()).toBe(true);
      const updated = JSON.parse(JSON.stringify(view.read()));
      expect(updated.cameras).toEqual([{ ...first, keys: [] }, initial.cameras[1]]);
      expect(updated.showGrid).toBe(false);
      expect(first.keys).toEqual([key]);
    } finally {
      render.mockRestore();
      await view.unmount();
    }
  });

  test.each(["可编辑", "共享只读"])("仅打开旧 v2 机位时不回写缺省 keys（%s）", async (mode) => {
    const readOnly = mode === "共享只读";
    const initial = migrateDirectorScene(createDefaultScene());
    delete initial.cameras[0].keys;
    const view = await workspace({ initial, readOnly });
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      expect(director().scene?.cameras[0].keys).toEqual([]);
      expect(await view.finish()).toBe(true);
      expect(view.read()).toBe(initial);
      expect(initial.cameras[0]).not.toHaveProperty("keys");
      expect(render).not.toHaveBeenCalled();
    } finally {
      render.mockRestore();
      await view.unmount();
    }
  });

  test("协作回执只清理了空关键帧时保留本地撤销历史", async () => {
    const view = await workspace();
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
      await view.finish();
      const stage = view.read() as Stage3DState;
      expect(director().past).toHaveLength(1);
      const remote = structuredClone(stage);
      for (const camera of remote.cameras) delete camera.keys;
      await view.receive(remote);
      expect(director().past).toHaveLength(1);
      expect(view.status()).toBe("confirmed");
    } finally {
      render.mockRestore();
      await view.unmount();
    }
  });

  test("只打开、查看和关闭不触发上传或迁移", async () => {
    const view = await workspace();
    const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(null);
    try {
      expect(await view.finish()).toBe(true);
      expect(render).not.toHaveBeenCalled();
      expect(view.read()).toEqual(view.initial);
    } finally {
      await view.unmount();
      render.mockRestore();
    }
  });

  test.each(["update", "reopen", "delete", "success"])(
    "缩略图在后台返回时按原始舞台确认写入（%s）",
    async (mode) => {
      const view = await workspace();
      const render = spyOn(renderModule, "renderThumbnail").mockResolvedValue(new Blob(["thumb"]));
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
      const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
      try {
        await dom.act(async () => director().updateExtras({ lightingPreset: "cyber" }));
        expect(await view.finish()).toBe(true);
        expect(upload).toHaveBeenCalledTimes(1);
        const captured = view.read() as Stage3DState;
        expect(captured.lightingPreset).toBe("cyber");
        director().close();
        if (mode === "update") await view.receive({ ...captured, duration: 8 });
        if (mode === "reopen") {
          await dom.act(async () => {
            director().open("director", { stage3d: captured });
            director().updateExtras({ lightingPreset: "golden" });
          });
        }
        if (mode === "delete") await view.remove();
        const before = view.read();
        await dom.act(async () => pending.resolve({ id: "7", url: "/thumb.jpg" } as never));
        if (mode === "success") {
          expect(view.read()).toEqual({ ...captured, thumb: { assetId: "7", url: "/thumb.jpg" } });
        } else {
          expect(view.read()).toEqual(before);
        }
      } finally {
        render.mockRestore();
        upload.mockRestore();
        await view.unmount();
      }
    },
  );
});
