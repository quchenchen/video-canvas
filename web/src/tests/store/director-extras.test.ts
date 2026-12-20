import { beforeEach, describe, expect, test } from "bun:test";

import { useDirectorStore } from "@/store/director";
import type { DirectorScene, Stage3DSnapshot } from "@/types";
import { createDefaultScene } from "@/utils/director/scene";
import { editorContentKey, resolveEditorData } from "@/utils/stage3d/editor-scene";

const store = () => useDirectorStore.getState();

const scene = (): DirectorScene => {
  let n = 0;
  return createDefaultScene(() => `id${++n}`);
};

beforeEach(() => {
  store().reset();
  store().open("node1", scene());
});

describe("Stage3D 独有字段（灯光/场景/快照/运镜）", () => {
  test("updateExtras 算一步撤销，可撤销/重做", () => {
    store().updateExtras({ lightingPreset: "cyber" });
    expect(store().extras.lightingPreset).toBe("cyber");
    expect(store().currentStage3D()?.lightingPreset).toBe("cyber");
    store().updateExtras({ showGrid: false, keyLightAngle: 90 });
    expect(store().currentStage3D()).toMatchObject({ showGrid: false, keyLightAngle: 90 });
    store().undo();
    expect(store().extras.lightingPreset).toBe("cyber");
    expect(store().extras.showGrid).toBeUndefined();
    store().redo();
    expect(store().extras.showGrid).toBe(false);
  });

  test("滑块拖动（commit:false）合并成一步撤销，回到拖动前的值", () => {
    const initial = store().extras;
    store().startGesture();
    store().updateExtras({ keyLightAngle: 100 }, { commit: false });
    store().updateExtras({ keyLightAngle: 140 }, { commit: false });
    store().updateExtras({ ambientIntensity: 0.5 }, { commit: false });
    expect(store().past).toHaveLength(0);
    expect(store().currentStage3D()).toMatchObject({ keyLightAngle: 140, ambientIntensity: 0.5 });
    store().endGesture();
    expect(store().past).toHaveLength(1);
    expect(store().pastExtras[0]).toEqual(initial);
    store().undo();
    expect(store().extras.keyLightAngle).toBeUndefined();
    expect(store().extras.ambientIntensity).toBeUndefined();
    store().redo();
    expect(store().extras.keyLightAngle).toBe(140);
  });

  test("删除机位同时清理引用它的快照，并与场景改动合并为一步可撤销事务", () => {
    store().addObject("camera");
    const [a, b] = store().scene!.cameras.map((camera) => camera.id);
    const snapshots: Stage3DSnapshot[] = [
      {
        id: "s-a",
        cameraId: a,
        label: "A 快照",
        assetId: "asset-a",
        createdAt: "2026-12-19T00:00:00.000Z",
      },
      {
        id: "s-b",
        cameraId: b,
        label: "B 快照",
        assetId: "asset-b",
        createdAt: "2026-12-19T00:00:00.000Z",
      },
    ];
    store().updateExtras({
      snapshots,
      startCameraId: a,
      endCameraId: b,
      cameraMoveEasing: "linear",
    });
    const removed = store().removeObject(a);
    expect(removed).toBe(1);
    expect(store().scene!.cameras.map((camera) => camera.id)).not.toContain(a);
    expect(store().extras.snapshots.map((item) => item.id)).toEqual(["s-b"]);
    expect(store().extras.startCameraId).toBeUndefined();
    expect(
      store()
        .currentStage3D()
        ?.snapshots?.map((item) => item.id),
    ).toEqual(["s-b"]);
    expect(store().currentStage3D()?.startCameraId).toBeUndefined();
    expect(store().past).toHaveLength(3);

    store().undo();
    expect(store().scene!.cameras.map((camera) => camera.id)).toContain(a);
    expect(store().extras.snapshots.map((item) => item.id)).toEqual(["s-a", "s-b"]);
    expect(store().extras.startCameraId).toBe(a);
    expect(store().extras.endCameraId).toBe(b);
    expect(
      store()
        .currentStage3D()
        ?.snapshots?.map((item) => item.id),
    ).toEqual(["s-a", "s-b"]);

    store().redo();
    expect(removed).toBe(1);
    expect(store().removeObject(b)).toBe(1);
    expect(store().extras.snapshots).toEqual([]);
  });

  test("删除机位清理起止机位 A/B 配置，剩余字段照常保存", () => {
    store().addObject("camera");
    const ids = store().scene!.cameras.map((camera) => camera.id);
    expect(ids).toHaveLength(2);
    const [a, b] = ids;
    store().updateExtras({ startCameraId: a, endCameraId: b, cameraMoveEasing: "linear" });
    expect(store().currentStage3D()).toMatchObject({
      startCameraId: a,
      endCameraId: b,
      cameraMoveEasing: "linear",
    });
    store().removeObject(a);
    expect(store().extras.startCameraId).toBeUndefined();
    expect(store().extras.endCameraId).toBe(b);
    expect(store().currentStage3D()?.endCameraId).toBe(b);
    expect(store().currentStage3D()?.startCameraId).toBeUndefined();
    store().removeObject(b);
    expect(store().extras.endCameraId).toBeUndefined();
    expect(store().currentStage3D()?.endCameraId).toBeUndefined();
  });

  test("GLB 道具写入 glbAssetId 并保留在 Stage3D props 中", () => {
    store().addObject("prop", { shape: "glb", glbAssetId: "asset-glb" });
    const prop = store().scene!.props.at(-1)!;
    expect(prop.shape).toBe("glb");
    expect(prop.glbAssetId).toBe("asset-glb");
    const stored = store()
      .currentStage3D()!
      .props.find((item) => item.id === prop.id)!;
    expect(stored.kind).toBe("glb");
    expect(stored.glbAssetId).toBe("asset-glb");
  });

  test("关节微调写入 actor.poseJoints，重置清空，重开读回；退出/换选清理编辑态", () => {
    const s = scene();
    const actorId = s.characters[0].id;
    store().open("node1", s);
    store().setJointEdit(actorId);
    expect(store().jointEditId).toBe(actorId);
    store().startGesture();
    store().updateActorJoints(actorId, { headYaw: 20 }, { commit: false });
    store().updateActorJoints(actorId, { headYaw: 20, leftArmRaise: 40 }, { commit: false });
    expect(store().past).toHaveLength(0);
    store().endGesture();
    expect(store().past).toHaveLength(1);
    expect(store().currentStage3D()!.actors[0].poseJoints).toEqual({
      headYaw: 20,
      leftArmRaise: 40,
    });

    // 重开读回 poseJoints 到独有字段
    const stage = store().currentStage3D()!;
    store().open("node2", { scene: s, stage3d: stage });
    expect(store().extras.actorJoints?.[actorId]).toEqual({
      headYaw: 20,
      leftArmRaise: 40,
    });
    expect(store().jointEditId).toBeNull();
    // 只改关节让基线指纹变化（首次有效修改）
    expect(JSON.stringify(store().extras.actorJoints)).toContain("headYaw");

    store().updateActorJoints(actorId, {});
    expect(store().currentStage3D()!.actors[0].poseJoints).toBeUndefined();
    store().undo();
    expect(store().currentStage3D()!.actors[0].poseJoints).toEqual({
      headYaw: 20,
      leftArmRaise: 40,
    });

    // 选中其他对象或删除人物会退出关节编辑
    store().addObject("prop");
    const propId = store().scene!.props.at(-1)!.id;
    store().setJointEdit(actorId);
    store().select(propId);
    expect(store().jointEditId).toBeNull();
    store().select(actorId);
    store().setJointEdit(actorId);
    store().removeObject(actorId);
    expect(store().jointEditId).toBeNull();
  });

  test("只改其他独有字段不会丢掉基线里未编辑的关节", () => {
    const s = scene();
    const actorId = s.characters[0].id;
    store().open("node1", s);
    store().updateActorJoints(actorId, { rightElbow: 45 });
    const stage = store().currentStage3D()!;
    store().open("node2", { scene: s, stage3d: stage });
    store().updateExtras({ lightingPreset: "cyber" });
    expect(store().currentStage3D()!.actors[0].poseJoints).toEqual({ rightElbow: 45 });
  });

  test("快照保存/删除写入独有字段并同步进 Stage3D", () => {
    const snapshot: Stage3DSnapshot = {
      id: "s1",
      cameraId: store().scene!.cameras[0].id,
      label: "机位1 快照",
      assetId: "asset-shot",
      createdAt: "2026-12-19T00:00:00.000Z",
    };
    store().updateExtras({ snapshots: [snapshot] });
    expect(store().currentStage3D()?.snapshots).toEqual([snapshot]);
    store().updateExtras({ snapshots: [] });
    expect(store().extras.snapshots).toEqual([]);
    expect(store().currentStage3D()?.snapshots).toBeUndefined();
  });

  test("资产地址按 assetId 缓存在内存，不进撤销栈", () => {
    store().setAssetUrl("asset-bg", "https://cdn/bg.jpg");
    expect(store().assetUrls["asset-bg"]).toBe("https://cdn/bg.jpg");
    store().undo();
    expect(store().assetUrls["asset-bg"]).toBe("https://cdn/bg.jpg");
  });

  test("资产错误与重试计数：重试清掉错误并递增计数触发重新加载", () => {
    store().setAssetError("asset-glb", "GLB 加载失败，已用占位体");
    expect(store().assetErrors["asset-glb"]).toBe("GLB 加载失败，已用占位体");
    store().retryAsset("asset-glb");
    expect(store().assetErrors["asset-glb"]).toBeUndefined();
    expect(store().assetRetry["asset-glb"]).toBe(1);
    store().setAssetError("asset-glb", "再次失败");
    store().clearAssetError("asset-glb");
    expect(store().assetErrors["asset-glb"]).toBeUndefined();
    expect(store().assetRetry["asset-glb"]).toBe(1);
  });

  test("clearPending 只清未记录临时姿态，不改场景与撤销栈", () => {
    const camera = store().scene!.cameras[0];
    store().startGesture();
    store().transformObject(camera.id, { x: camera.x + 1 });
    // 无关键帧的机位直接改静态状态；造一个带关键帧的机位验证 pending
    store().recordKey(camera.id);
    store().endGesture();
    store().transformObject(camera.id, { x: camera.x + 2 });
    expect(Object.keys(store().pending)).toContain(camera.id);
    const pastBefore = store().past.length;
    store().clearPending();
    expect(store().pending).toEqual({});
    expect(store().past).toHaveLength(pastBefore);
  });

  test("打开 v2 舞台时读回灯光、背景、快照与 A→B 字段", () => {
    const base = createDefaultScene(() => "x");
    const camera = base.cameras[0];
    const stage3d = {
      version: 2,
      duration: 3,
      activeCameraId: camera.id,
      actors: [],
      props: [],
      cameras: [
        {
          id: camera.id,
          label: camera.name,
          position: [camera.x, camera.y, camera.z],
          target: [0, 1, 0],
          fov: camera.fov,
          aspectRatio: "2.39:1",
          keys: [],
        },
        {
          id: "cam-b",
          label: "B",
          position: [4, 2, 4],
          target: [0, 1, 0],
          fov: 35,
          aspectRatio: "16:9",
          keys: [],
        },
      ],
      lightingPreset: "golden",
      keyLightAngle: 150,
      ambientIntensity: 0.7,
      showGrid: false,
      scenePrompt: "黄昏街角",
      backdropAssetId: "asset-bg",
      startCameraId: camera.id,
      endCameraId: "cam-b",
      cameraMoveEasing: "linear",
      snapshots: [
        {
          id: "s1",
          cameraId: camera.id,
          label: "机位1 快照",
          assetId: "asset-shot",
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };
    store().open("node2", { scene: base, stage3d });
    expect(store().storedKind).toBe("v2");
    expect(store().readOnlyReason).toBeNull();
    expect(store().extras).toMatchObject({
      lightingPreset: "golden",
      keyLightAngle: 150,
      ambientIntensity: 0.7,
      showGrid: false,
      scenePrompt: "黄昏街角",
      backdropAssetId: "asset-bg",
      startCameraId: camera.id,
      endCameraId: "cam-b",
      cameraMoveEasing: "linear",
    });
    expect(store().extras.snapshots).toHaveLength(1);
    expect(store().scene!.cameras.find((c) => c.id === camera.id)?.aspect).toBe(2.39);
  });

  test("未知/损坏版本只读：拒绝独有字段、添加与删除修改", () => {
    store().reset();
    store().open("node3", { scene: scene(), stage3d: { version: 99 } });
    expect(store().readOnlyReason).toBe("unsupported");
    const before = JSON.stringify(store().scene);
    const extrasBefore = JSON.stringify(store().extras);
    store().updateExtras({ lightingPreset: "golden" });
    store().updateExtras({ keyLightAngle: 30 }, { commit: false });
    store().addObject("prop");
    store().removeObject(store().scene!.cameras[0].id);
    expect(JSON.stringify(store().scene)).toBe(before);
    expect(JSON.stringify(store().extras)).toBe(extrasBefore);
    expect(store().currentStage3D()).toBeNull();
  });
});

describe("关节编辑与状态指纹", () => {
  const v2WithoutJoints = () => {
    const s = scene();
    const actorId = s.characters[0].id;
    const base = {
      version: 2 as const,
      duration: s.duration,
      activeCameraId: s.activeCameraId,
      actors: [
        {
          id: actorId,
          label: s.characters[0].name,
          color: s.characters[0].color,
          position: [0, 0, 0] as [number, number, number],
          rotationY: 0,
          height: 1.7,
          posePreset: "stand" as const,
          figureModel: "male" as const,
        },
      ],
      cameras: [],
      props: [],
    };
    return { base, actorId };
  };

  test("首次关节微调自动保存后撤销，人物不应又带回刚保存的关节", () => {
    const { base, actorId } = v2WithoutJoints();
    store().open("node-j1", { stage3d: base });
    store().updateActorJoints(actorId, { headYaw: 20 });
    const saved = store().currentStage3D()!;
    expect(saved.actors[0].poseJoints).toEqual({ headYaw: 20 });
    store().markSaved(saved, editorContentKey(store().scene!, store().extras));
    expect(store().currentStage3D()!.actors[0].poseJoints).toEqual({ headYaw: 20 });

    store().undo();
    expect(store().currentStage3D()!.actors[0].poseJoints).toBeUndefined();
    store().redo();
    expect(store().currentStage3D()!.actors[0].poseJoints).toEqual({ headYaw: 20 });
    store().reset();
  });

  test("清空从未微调的人物是有效无操作：不记撤销也不改内容指纹", () => {
    const { base, actorId } = v2WithoutJoints();
    store().open("node-j2", { stage3d: base });
    const beforeKey = store().baselineEditorKey;
    const beforePast = store().past.length;
    store().updateActorJoints(actorId, {});
    expect(store().past).toHaveLength(beforePast);
    expect(store().extras.actorJoints).toBeUndefined();
    expect(editorContentKey(store().scene!, store().extras)).toBe(beforeKey);
    store().reset();
  });

  test("真实重置不残留空条目：保存后往返指纹一致，不误判为远端替换", () => {
    const { base, actorId } = v2WithoutJoints();
    store().open("node-j3", { stage3d: base });
    store().updateActorJoints(actorId, { headYaw: 20 });
    const saved = store().currentStage3D()!;
    store().markSaved(saved, editorContentKey(store().scene!, store().extras));
    store().updateActorJoints(actorId, {});
    expect(store().extras.actorJoints).toBeUndefined();
    expect(store().currentStage3D()!.actors[0].poseJoints).toBeUndefined();
    const key = editorContentKey(store().scene!, store().extras);
    const savedReset = store().currentStage3D()!;
    store().markSaved(savedReset, key);
    const resolved = resolveEditorData({ stage3d: savedReset });
    expect(editorContentKey(resolved.scene, resolved.extras)).toBe(key);
    store().reset();
  });
});

describe("Stage3D 文档缓存", () => {
  test("场景未变时 currentStage3D 返回同一引用，编辑后重新合并", () => {
    const s = scene();
    store().open("node-cache", s);
    const first = store().currentStage3D();
    expect(first).toBeTruthy();
    expect(store().currentStage3D()).toBe(first);
    store().updateExtras({ lightingPreset: "cyber" });
    const second = store().currentStage3D();
    expect(second).not.toBe(first);
    expect(second?.lightingPreset).toBe("cyber");
    expect(store().currentStage3D()).toBe(second);
    store().reset();
  });
});
