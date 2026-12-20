import { describe, expect, spyOn, test } from "bun:test";

import * as figureModule from "@/utils/director/figure";
import * as renderModule from "@/utils/director/render";
import { poseLookupAt } from "@/utils/director/sample";
import { createDefaultScene } from "@/utils/director/scene";

import type { CameraPose, CharacterPose, DirectorScene } from "@/types";
import { captureDirectorFrame, captureSize } from "@/utils/director/capture";
import { referencedStageAssetIds, stageVisualsFromEditor } from "@/utils/director/stage-visuals";

const pose: CameraPose = { x: 0, y: 1.7, z: 5, yaw: 0, pitch: 0, fov: 50 };
const emptyScene: DirectorScene = {
  version: 1,
  duration: 3,
  activeCameraId: "",
  characters: [],
  props: [],
  cameras: [],
};

describe("试拍/快照尺寸与画面入口", () => {
  test("按画幅取长边 1280 且短边取偶数", () => {
    expect(captureSize("16:9")).toEqual({ width: 1280, height: 720 });
    expect(captureSize("9:16")).toEqual({ width: 720, height: 1280 });
    expect(captureSize("1:1")).toEqual({ width: 1280, height: 1280 });
    expect(captureSize("4:3")).toEqual({ width: 1280, height: 960 });
    expect(captureSize("21:9")).toEqual({ width: 1280, height: 548 });
  });

  test("2.39:1 等自定义任意画幅按比例算偶数短边", () => {
    // 1280 / 2.39 = 535.56 -> 536（偶数，H.264 要求）
    expect(captureSize("2.39:1")).toEqual({ width: 1280, height: 536 });
    expect(captureSize(2.39)).toEqual({ width: 1280, height: 536 });
    expect(captureSize(0.5)).toEqual({ width: 640, height: 1280 });
  });

  test("机位不存在时试拍直接返回 null，不渲染也不上传", async () => {
    const blob = await captureDirectorFrame({
      scene: emptyScene,
      cameraId: "missing",
      pose,
      aspect: "16:9",
      time: 0,
    });
    expect(blob).toBeNull();
  });
});

describe("场景视觉参数", () => {
  test("灯光/网格/背景地址从独有字段和资产地址表映射", () => {
    const visuals = stageVisualsFromEditor(
      {
        snapshots: [],
        lightingPreset: "golden",
        keyLightAngle: 120,
        ambientIntensity: 0.6,
        showGrid: false,
        backdropAssetId: "asset-bg",
      },
      { "asset-bg": "https://cdn/bg.jpg" },
    );
    expect(visuals).toEqual({
      lightingPreset: "golden",
      keyLightAngle: 120,
      ambientIntensity: 0.6,
      showGrid: false,
      backdropUrl: "https://cdn/bg.jpg",
      backdropAssetId: "asset-bg",
      assetUrls: { "asset-bg": "https://cdn/bg.jpg" },
    });
  });

  test("没有背景或没有独有字段时背景地址为 undefined", () => {
    const visuals = stageVisualsFromEditor(undefined, {});
    expect(visuals.backdropUrl).toBeUndefined();
    expect(visuals.lightingPreset).toBeUndefined();
    expect(
      stageVisualsFromEditor({ snapshots: [], backdropAssetId: "missing" }, {}).backdropUrl,
    ).toBeUndefined();
  });
});

describe("舞台资产引用收集", () => {
  test("收集背景、场景/道具 GLB、快照与最近抓取图并去重排序", () => {
    const ids = referencedStageAssetIds({
      extras: {
        snapshots: [
          {
            id: "s1",
            cameraId: "c1",
            label: "快照",
            assetId: "shot-1",
            createdAt: "2026-12-19T00:00:00.000Z",
          },
        ],
        backdropAssetId: "bg-1",
        glbAssetId: "glb-scene",
      },
      scene: { props: [{ glbAssetId: "glb-prop" } as never] },
      base: {
        version: 2,
        duration: 3,
        activeCameraId: "c1",
        actors: [],
        props: [],
        cameras: [
          {
            id: "c1",
            label: "机位1",
            position: [0, 0, 0],
            target: [0, 0, -1],
            fov: 50,
            aspectRatio: "16:9",
            lastCaptureAssetId: "shot-last",
          },
        ],
      },
    });
    expect(ids).toEqual(["bg-1", "glb-prop", "glb-scene", "shot-1", "shot-last"]);
  });

  test("没有引用时返回空数组", () => {
    expect(referencedStageAssetIds({})).toEqual([]);
  });
});

describe("试拍/快照人物姿态查询", () => {
  const keyedScene = () => {
    const base = createDefaultScene(() => {
      let n = 0;
      return `id${++n}`;
    });
    const character = base.characters[0];
    return {
      ...base,
      characters: [
        {
          ...character,
          x: 0,
          z: 0,
          keys: [
            { t: 0, x: 0, z: 0, yaw: 0, ease: "linear" as const },
            { t: 3, x: 3, z: 0, yaw: 0, ease: "linear" as const },
          ],
        },
      ],
    };
  };

  const mockShotRenderer = (captured: { poseOf?: (id: string) => unknown }) => {
    const load = spyOn(figureModule, "loadFigureModels").mockResolvedValue(true);
    const create = spyOn(renderModule, "createShotRenderer").mockReturnValue({
      canvas: {} as HTMLCanvasElement,
      setSize: () => {},
      render: () => true,
      renderPose: (_scene, poseOf) => {
        captured.poseOf = poseOf;
      },
      ready: async () => {},
      toBlob: async () => new Blob(["jpg"], { type: "image/jpeg" }),
      dispose: () => {},
    } as never);
    return () => {
      load.mockRestore();
      create.mockRestore();
    };
  };

  test("传入 poseOf 时用其渲染人物，未记录临时姿态优先于已保存关键帧", async () => {
    const scene = keyedScene();
    const actorId = scene.characters[0].id;
    const captured: { poseOf?: (id: string) => unknown } = {};
    const restore = mockShotRenderer(captured);
    try {
      const pending: Record<string, CharacterPose> = { [actorId]: { x: 9, z: 0, yaw: 0 } };
      const blob = await captureDirectorFrame({
        scene,
        cameraId: scene.cameras[0].id,
        pose,
        aspect: "16:9",
        time: 1,
        poseOf: poseLookupAt(scene, 1, pending),
      });
      expect(blob).not.toBeNull();
      expect(captured.poseOf?.(actorId)).toEqual({ x: 9, z: 0, yaw: 0 });
    } finally {
      restore();
    }
  });

  test("不传 poseOf 时仍按 time 从已保存关键帧采样人物", async () => {
    const scene = keyedScene();
    const actorId = scene.characters[0].id;
    const captured: { poseOf?: (id: string) => unknown } = {};
    const restore = mockShotRenderer(captured);
    try {
      await captureDirectorFrame({
        scene,
        cameraId: scene.cameras[0].id,
        pose,
        aspect: "16:9",
        time: 1,
      });
      expect(captured.poseOf?.(actorId)).toEqual({ x: 1, z: 0, yaw: 0 });
    } finally {
      restore();
    }
  });
});
