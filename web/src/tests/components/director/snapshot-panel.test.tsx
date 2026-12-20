import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ReactFlowProvider, useReactFlow, useStoreApi } from "@xyflow/react";
import { useEffect } from "react";

import * as assetApi from "@/api/asset";
import { SnapshotPanel } from "@/components/director/snapshot-panel";
import { useDirectorStore } from "@/store/director";
import type { CanvasEdge, CanvasNode, Stage3DSnapshot } from "@/types";
import * as captureModule from "@/utils/director/capture";
import { createDefaultScene } from "@/utils/director/scene";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

const store = () => useDirectorStore.getState();
let dom: DomEnv;

const directorNode: CanvasNode = {
  id: "director-node",
  type: "canvas",
  position: { x: 0, y: 0 },
  data: { kind: "director", label: "导演台1" },
};

beforeEach(async () => {
  dom = await installDom();
  store().reset();
});

afterEach(() => {
  store().reset();
  dom.restore();
});

const clickButtonText = async (root: ParentNode, text: string) => {
  const button = [...root.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  await dom.click(button);
};

const imageNodes = (flow: ReturnType<typeof useReactFlow<CanvasNode, CanvasEdge>>) =>
  flow.getNodes().filter((node) => node.data.kind === "image");

function mountPanel(initialNodes: CanvasNode[] = [directorNode]) {
  let flow: ReturnType<typeof useReactFlow<CanvasNode, CanvasEdge>> | null = null;
  function FlowApi() {
    const api = useReactFlow<CanvasNode, CanvasEdge>();
    const rfStore = useStoreApi<CanvasNode, CanvasEdge>();
    useEffect(() => {
      flow = api;
    }, [api]);
    useEffect(() => {
      const state = rfStore.getState();
      if (!state.hasDefaultNodes || !state.hasDefaultEdges) {
        rfStore.setState({ hasDefaultNodes: true, hasDefaultEdges: true });
      }
    }, [rfStore]);
    return null;
  }
  const getFlow = () => {
    if (!flow) throw new Error("React Flow 尚未挂载");
    return flow;
  };
  return dom
    .mount(
      <ReactFlowProvider initialNodes={initialNodes}>
        <FlowApi />
        <SnapshotPanel nodeId="director-node" />
      </ReactFlowProvider>,
    )
    .then((view) => ({ ...view, getFlow }));
}

describe("快照面板发送去重与素材可用性", () => {
  test("发送后节点变化会刷新已发送状态；删掉节点后又能再次发送", async () => {
    store().open("director-node", createDefaultScene());
    const cameraId = store().scene!.cameras[0].id;
    const snapshot: Stage3DSnapshot = {
      id: "s1",
      cameraId,
      label: "机位1 快照",
      assetId: "asset-1",
      createdAt: "2026-12-19T00:00:00.000Z",
    };
    store().updateExtras({ snapshots: [snapshot] });
    store().setAssetUrl("asset-1", "/files/1.jpg");
    store().setAssetDimensions("asset-1", { width: 720, height: 1280 });
    const view = await mountPanel();
    try {
      const sendButton = () =>
        view.container.querySelector('button[aria-label="发送 机位1 快照 到画布"]');
      await dom.click(sendButton());
      await dom.flush();
      expect(imageNodes(view.getFlow())).toHaveLength(1);
      const [added] = imageNodes(view.getFlow());
      expect(added.data.status).toBe("done");
      expect(added.data.mediaAspect).toBeCloseTo(720 / 1280, 6);
      expect(view.container.textContent).toContain("已发送");
      expect(sendButton()).toBeNull();

      await dom.act(async () => {
        view.getFlow().setNodes((nodes) => nodes.filter((node) => node.id !== added.id));
      });
      await dom.flush();
      expect(sendButton()).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  test("图片地址不可用时单张和批量发送都禁用；恢复地址后才能发送", async () => {
    store().open("director-node", createDefaultScene());
    const cameraId = store().scene!.cameras[0].id;
    store().updateExtras({
      snapshots: [
        {
          id: "s1",
          cameraId,
          label: "机位1 快照",
          assetId: "asset-missing",
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    });
    const view = await mountPanel();
    try {
      const single = () =>
        view.container.querySelector('button[aria-label="发送 机位1 快照 到画布"]');
      expect((single() as HTMLButtonElement).disabled).toBe(true);
      await dom.click(view.container.querySelector('input[type="checkbox"]'));
      await dom.flush();
      const bulk = () =>
        [...view.container.querySelectorAll("button")].find((item) =>
          item.textContent?.includes("发送所选"),
        )!;
      expect(bulk().disabled).toBe(true);
      expect(bulk().textContent).toContain("发送所选（0）");
      expect(imageNodes(view.getFlow())).toHaveLength(0);

      await dom.act(async () => {
        store().setAssetUrl("asset-missing", "/files/back.jpg");
      });
      await dom.flush();
      expect((single() as HTMLButtonElement).disabled).toBe(false);
      await dom.click(single());
      await dom.flush();
      expect(imageNodes(view.getFlow())).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});

describe("快照任务会话级持久化与冻结输入", () => {
  test("上传中收起面板（卸载）再回来仍显示进行中任务，完成后保存且不重复上传", async () => {
    store().open("director-node", createDefaultScene());
    const capture = spyOn(captureModule, "captureDirectorFrame").mockResolvedValue(
      new Blob(["jpg"], { type: "image/jpeg" }),
    );
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof assetApi.uploadAsset>>>();
    const upload = spyOn(assetApi, "uploadAsset").mockReturnValue(pending.promise);
    let view = await mountPanel();
    try {
      await clickButtonText(view.container, "抓取当前机位");
      await dom.flush();
      expect(upload).toHaveBeenCalledTimes(1);
      expect(store().snapshotJobs).toHaveLength(1);
      await view.unmount();

      view = await mountPanel();
      expect(view.container.textContent).toContain("正在上传图片资产");
      const captureButton = [...view.container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("抓取当前机位"),
      )!;
      expect(captureButton.disabled).toBe(true);

      pending.resolve({
        id: "asset-shot",
        url: "/files/shot.jpg",
        width: 720,
        height: 1280,
      } as never);
      await dom.flush();
      expect(store().extras.snapshots).toHaveLength(1);
      expect(store().snapshotJobs).toEqual([]);
      expect(store().assetDimensions["asset-shot"]).toEqual({ width: 720, height: 1280 });
    } finally {
      await view.unmount();
      capture.mockRestore();
      upload.mockRestore();
    }
  });

  test("上传失败后保留文件，重新挂载后可只重传不重拍", async () => {
    store().open("director-node", createDefaultScene());
    const capture = spyOn(captureModule, "captureDirectorFrame").mockResolvedValue(
      new Blob(["jpg"], { type: "image/jpeg" }),
    );
    const upload = spyOn(assetApi, "uploadAsset")
      .mockRejectedValueOnce(new Error("网络失败"))
      .mockResolvedValueOnce({ id: "asset-retry", url: "/files/retry.jpg" } as never);
    let view = await mountPanel();
    try {
      await clickButtonText(view.container, "抓取当前机位");
      await dom.flush();
      expect(store().snapshotJobs).toHaveLength(1);
      expect(store().snapshotJobs[0].status).toBe("failed");
      expect(store().snapshotJobs[0].file).toBeDefined();
      expect(view.container.textContent).toContain("网络失败");
      await view.unmount();

      view = await mountPanel();
      expect(view.container.textContent).toContain("网络失败");
      await clickButtonText(view.container, "重试");
      await dom.flush();
      expect(capture).toHaveBeenCalledTimes(1);
      expect(upload).toHaveBeenCalledTimes(2);
      expect(store().extras.snapshots).toHaveLength(1);
      expect(store().snapshotJobs).toEqual([]);
    } finally {
      await view.unmount();
      capture.mockRestore();
      upload.mockRestore();
    }
  });

  test("批量抓取排队时冻结场景、灯光与播放头，后续拖动/改时间不影响这批画面", async () => {
    store().open("director-node", createDefaultScene());
    store().addObject("camera");
    const actorId = store().scene!.characters[0].id;
    const originalX = store().scene!.characters[0].x;
    store().updateExtras({ backdropAssetId: "bg", lightingPreset: "studio" });
    store().setTime(0.5);
    const assetPending = Promise.withResolvers<{ id: string; url: string }>();
    const getAsset = spyOn(assetApi, "getAsset").mockReturnValue(assetPending.promise as never);
    const capture = spyOn(captureModule, "captureDirectorFrame").mockResolvedValue(
      new Blob(["jpg"], { type: "image/jpeg" }),
    );
    let uploadIndex = 0;
    const upload = spyOn(assetApi, "uploadAsset").mockImplementation(
      async () =>
        ({
          id: `asset-${++uploadIndex}`,
          url: `/files/${uploadIndex}.jpg`,
          width: 1280,
          height: 720,
        }) as never,
    );
    const view = await mountPanel();
    try {
      await clickButtonText(view.container, "抓取全部");
      await dom.flush();
      // 等待地址解析期间改变播放头、人物位置和灯光
      await dom.act(async () => {
        store().setTime(2);
        store().updateObject(actorId, { x: 9 });
        store().updateExtras({ lightingPreset: "cyber" });
      });
      assetPending.resolve({ id: "bg", url: "/files/bg.jpg" });
      await dom.flush();
      expect(capture).toHaveBeenCalledTimes(2);
      for (const call of capture.mock.calls) {
        const input = call[0] as Parameters<typeof captureModule.captureDirectorFrame>[0];
        expect(input.time).toBe(0.5);
        expect(input.scene.characters[0].x).toBe(originalX);
        expect(input.visuals?.lightingPreset).toBe("studio");
        expect(input.visuals?.backdropUrl).toBe("/files/bg.jpg");
        expect(input.poseOf?.(actorId)).toBeDefined();
      }
      expect(store().extras.snapshots).toHaveLength(2);
      expect(store().snapshotJobs).toEqual([]);
      expect(store().assetDimensions["asset-1"]).toEqual({ width: 1280, height: 720 });
    } finally {
      await view.unmount();
      getAsset.mockRestore();
      capture.mockRestore();
      upload.mockRestore();
    }
  });
});
