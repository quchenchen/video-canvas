import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import * as assetApi from "@/api/asset";
import { openDirector } from "@/components/director/open-director";
import { useDirectorStore } from "@/store/director";
import * as webgl from "@/utils/director/webgl";
import {
  canvasScopedMediaPath,
  ensureDirectorVisualAssetUrls,
  resolveDirectorAssetUrl,
} from "@/utils/director/asset-urls";
import { prepareDirectorExport } from "@/utils/director/export-session";
import { createDefaultScene } from "@/utils/director/scene";
import { projectedStageAssetUrls } from "@/utils/director/stage-visuals";
import service from "@/utils/requests/service";

const store = () => useDirectorStore.getState();

const scene = () => createDefaultScene(() => `id${Math.random()}`);

beforeEach(() => {
  store().reset();
});

afterEach(() => {
  store().reset();
});

describe("画布作用域素材地址解析", () => {
  test("生成走登录态的画布媒体路径，兼容共享查看者与协作者", () => {
    expect(canvasScopedMediaPath("c1", "asset 2")).toBe("/canvas/c1/media/asset%202");
    expect(canvasScopedMediaPath("canvas/a", "12")).toBe("/canvas/canvas%2Fa/media/12");
  });

  test("共享/协作投影里的 Stage3D 素材地址表只保留画布媒体地址", () => {
    expect(
      projectedStageAssetUrls({
        stage3dAssetUrls: {
          "201": "/api/v1/canvas-media/c1/a1",
          "202": "",
          "203": "/files/private",
          "204": 4,
        },
      }),
    ).toEqual({ "201": "/api/v1/canvas-media/c1/a1" });
    expect(projectedStageAssetUrls({})).toEqual({});
    expect(projectedStageAssetUrls(undefined)).toEqual({});
  });

  test("打开导演台时带入画布 ID 与投影附带的 Stage3D 素材地址", () => {
    const support = spyOn(webgl, "supportsWebGL2").mockReturnValue(true);
    try {
      openDirector(
        "node-open",
        {
          kind: "director",
          label: "导演台",
          scene: scene(),
          stage3dAssetUrls: { "asset-1": "/api/v1/canvas-media/c1/a1" },
        },
        { canvasId: "c1" },
      );
      expect(store().nodeId).toBe("node-open");
      expect(store().canvasId).toBe("c1");
      expect(store().assetUrls).toEqual({ "asset-1": "/api/v1/canvas-media/c1/a1" });
    } finally {
      support.mockRestore();
      store().close();
    }
  });

  test("优先用素材查询；非所有者失败时回退到画布作用域媒体下载", async () => {
    const s = scene();
    store().open("director", s, { canvasId: "c1" });
    const getAsset = spyOn(assetApi, "getAsset").mockRejectedValue(new Error("forbidden"));
    const request = spyOn(service, "request").mockResolvedValue(
      new Blob(["png"], { type: "image/png" }) as never,
    );
    const create = spyOn(URL, "createObjectURL").mockReturnValue("blob:scoped");
    try {
      const url = await resolveDirectorAssetUrl("202", {
        sessionId: store().sessionId,
        canvasId: "c1",
      });
      expect(url).toBe("blob:scoped");
      expect(getAsset).toHaveBeenCalledWith("202");
      expect(request).toHaveBeenCalledWith({
        url: "/canvas/c1/media/202",
        method: "get",
        responseType: "blob",
        silent: true,
      });
      expect(store().assetUrls["202"]).toBe("blob:scoped");
    } finally {
      getAsset.mockRestore();
      request.mockRestore();
      create.mockRestore();
    }
  });
});

describe("导出/试拍前等待视觉资产地址", () => {
  test("缺失地址会发起解析并等待完成，结果包含完整地址表", async () => {
    const s = scene();
    store().open("director", s);
    store().updateExtras({ backdropAssetId: "bg" });
    store().addObject("prop", { shape: "glb", glbAssetId: "glb" });
    const bg = Promise.withResolvers<{ id: string; url: string }>();
    const glb = Promise.withResolvers<{ id: string; url: string }>();
    const calls: string[] = [];
    const getAsset = spyOn(assetApi, "getAsset").mockImplementation((id) => {
      calls.push(String(id));
      return String(id) === "bg" ? bg.promise : glb.promise;
    });
    try {
      const first = ensureDirectorVisualAssetUrls();
      const second = ensureDirectorVisualAssetUrls();
      await Promise.resolve();
      expect(calls.sort()).toEqual(["bg", "glb"]);
      expect(store().assetUrls).toEqual({});
      bg.resolve({ id: "bg", url: "/files/bg.jpg" });
      glb.resolve({ id: "glb", url: "/files/glb.glb" });
      const [left, right] = await Promise.all([first, second]);
      expect(left).toEqual({
        ok: true,
        assetUrls: { bg: "/files/bg.jpg", glb: "/files/glb.glb" },
      });
      expect(right).toEqual(left);
    } finally {
      getAsset.mockRestore();
    }
  });

  test("任一视觉资产地址失败时返回缺失列表并写入错误", async () => {
    store().open("director", scene());
    store().updateExtras({ backdropAssetId: "bg" });
    store().addObject("prop", { shape: "glb", glbAssetId: "glb" });
    const getAsset = spyOn(assetApi, "getAsset").mockImplementation(async (id) => {
      if (String(id) === "bg") throw new Error("not found");
      return { id: String(id), url: "/files/glb.glb" } as never;
    });
    try {
      const result = await ensureDirectorVisualAssetUrls();
      expect(result).toEqual({ ok: false, missing: ["bg"] });
      expect(store().assetErrors.bg).toBe("素材地址加载失败");
      expect(store().assetUrls.glb).toBe("/files/glb.glb");
    } finally {
      getAsset.mockRestore();
    }
  });

  test("解析中切换导演台会话：旧结果被丢弃，不写入新会话", async () => {
    store().open("director-a", scene());
    store().updateExtras({ backdropAssetId: "bg" });
    const pending = Promise.withResolvers<{ id: string; url: string }>();
    const getAsset = spyOn(assetApi, "getAsset").mockReturnValue(pending.promise as never);
    try {
      const waiting = ensureDirectorVisualAssetUrls();
      await Promise.resolve();
      store().open("director-b", scene());
      pending.resolve({ id: "bg", url: "/files/old.jpg" });
      const result = await waiting;
      expect(result.ok).toBe(false);
      expect(store().scene).not.toBeNull();
      expect(store().nodeId).toBe("director-b");
      expect(store().assetUrls).toEqual({});
      expect(store().assetErrors).toEqual({});
    } finally {
      getAsset.mockRestore();
    }
  });

  test("导出准备在资产地址就绪后才冻结场景与视觉设置；切会话时不产出生效输入", async () => {
    store().open("director", scene(), { canvasId: "c1" });
    store().updateExtras({ backdropAssetId: "bg", lightingPreset: "golden" });
    const pending = Promise.withResolvers<{ id: string; url: string }>();
    const getAsset = spyOn(assetApi, "getAsset").mockReturnValue(pending.promise as never);
    try {
      const run = prepareDirectorExport();
      await Promise.resolve();
      pending.resolve({ id: "bg", url: "/files/bg.jpg" });
      const prepared = await run;
      expect(prepared.ok).toBe(true);
      if (prepared.ok) {
        expect(prepared.input.visuals.backdropUrl).toBe("/files/bg.jpg");
        expect(prepared.input.visuals.lightingPreset).toBe("golden");
      }

      const slow = Promise.withResolvers<{ id: string; url: string }>();
      getAsset.mockReturnValue(slow.promise as never);
      store().open("director-again", scene());
      store().updateExtras({ backdropAssetId: "bg2" });
      const staleRun = prepareDirectorExport();
      await Promise.resolve();
      store().open("director-other", scene());
      slow.resolve({ id: "bg2", url: "/files/old.jpg" });
      const stale = await staleRun;
      expect(stale).toMatchObject({ ok: false });
      expect(store().assetUrls).toEqual({});
    } finally {
      getAsset.mockRestore();
    }
  });

  test("导出准备遇到资产地址失败返回明确原因", async () => {
    store().open("director", scene());
    store().updateExtras({ backdropAssetId: "bg" });
    const getAsset = spyOn(assetApi, "getAsset").mockRejectedValue(new Error("gone"));
    try {
      const prepared = await prepareDirectorExport();
      expect(prepared).toEqual({ ok: false, reason: "assets" });
    } finally {
      getAsset.mockRestore();
    }
  });
});
