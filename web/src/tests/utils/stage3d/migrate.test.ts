import { describe, expect, test } from "bun:test";

import type { DirectorScene } from "@/types";
import { cameraTargetFromAngles } from "@/utils/stage3d/camera-math";
import {
  DEG,
  ensureStage3D,
  inspectStoredStage3D,
  isStage3DState,
  migrateDirectorScene,
  migrateStage3DInput,
  normalizeStage3D,
  STAGE3D_POSE_PRESET,
} from "@/utils/stage3d/migrate";
import { createDefaultScene } from "@/utils/director/scene";

function sampleScene(): DirectorScene {
  const scene = createDefaultScene(() => "id1");
  scene.duration = 8;
  scene.characters[0] = {
    ...scene.characters[0],
    id: "char-a",
    name: "女主",
    color: "#fca5a5",
    model: "female",
    pose: "talk",
    scale: 1.1,
    x: 1.2,
    z: -0.8,
    yaw: 90,
    keys: [
      { t: 1, x: 0, z: 0, yaw: 180, ease: "smooth" },
      { t: 0, x: 1.2, z: -0.8, yaw: 90, ease: "linear" },
    ],
    locked: true,
  };
  scene.props = [
    {
      id: "prop-1",
      name: "桌子1",
      shape: "table",
      x: 2,
      z: -1.5,
      yaw: 45,
      w: 1.6,
      h: 0.75,
      d: 0.9,
      hidden: true,
    },
  ];
  scene.cameras = [
    {
      id: "cam-1",
      name: "机位1",
      x: 0,
      y: 1.6,
      z: 4,
      yaw: 15,
      pitch: -5,
      fov: 50,
      aspect: "9:16",
      lookAt: "char-a",
      keys: [
        { t: 2, x: 0, y: 1.6, z: 4, yaw: 15, pitch: -5, fov: 50, ease: "linear" },
        { t: 0, x: 0, y: 1.6, z: 4, yaw: 0, pitch: 0, fov: 50, ease: "smooth" },
      ],
    },
  ];
  scene.activeCameraId = "cam-1";
  scene.thumb = { assetId: "12", url: "/files/12" };
  return scene;
}

function v1Raw() {
  return {
    version: 1,
    duration: 6,
    activeCameraId: "c1",
    presetId: "p1",
    cameraMoveEasing: "linear",
    glbRelativePath: "/assets/77",
    backdropImagePath: "/files/88",
    unknownTopField: "drop",
    actors: [
      {
        id: "a1",
        label: "女主",
        position: [1, 0, 2],
        rotationY: 1.5,
        height: 1.68 * 1.1,
        uniformScale: 1.1,
        posePreset: "action",
        legacyPose: "lying",
        figureModel: "female",
        keys: [],
      },
    ],
    cameras: [
      {
        id: "c1",
        position: [0, 1.6, 4],
        yaw: 15,
        pitch: -5,
        fov: 50,
        aspectRatio: "9:16",
        lookAt: "a1",
        lastCapturePath: "/files/33",
        keys: [{ t: 0, x: 0, y: 1.6, z: 4, yaw: 15, pitch: -5, fov: 50, ease: "linear" }],
      },
    ],
    props: [
      {
        id: "p1",
        kind: "box",
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [2, 0.5, 1],
        glbAssetId: "55",
      },
    ],
    snapshots: [
      {
        id: "s1",
        cameraId: "c1",
        label: "快照",
        assetPath: "asset:66",
        createdAt: "2026-12-18T00:00:00Z",
      },
    ],
    thumb: { assetId: "12", url: "/files/12" },
  };
}

describe("DirectorScene → Stage3DState 迁移", () => {
  test("人物映射到 v2 actors：站位、朝向弧度、身高、精确姿势与关键帧", () => {
    const state = migrateDirectorScene(sampleScene());
    expect(state.version).toBe(2);
    expect(state.duration).toBe(8);
    expect(state.activeCameraId).toBe("cam-1");
    expect(state.actors).toHaveLength(1);
    const actor = state.actors[0];
    expect(actor).toMatchObject({
      id: "char-a",
      label: "女主",
      color: "#fca5a5",
      position: [1.2, 0, -0.8],
      rotationY: 90 * DEG,
      height: 1.68 * 1.1,
      uniformScale: 1.1,
      posePreset: "dialogue",
      legacyPose: "talk",
      figureModel: "female",
      locked: true,
    });
    expect(actor.keys?.map((key) => key.t)).toEqual([0, 1]);
    expect(actor.keys?.[0].ease).toBe("linear");
  });

  test("机位映射到 v2 cameras：位置、目标点、画幅、看向与关键帧（不再存 yaw/pitch）", () => {
    const state = migrateDirectorScene(sampleScene());
    expect(state.cameras).toHaveLength(1);
    const camera = state.cameras[0] as (typeof state.cameras)[number] & {
      yaw?: unknown;
      pitch?: unknown;
    };
    const target = cameraTargetFromAngles([0, 1.6, 4], 15, -5);
    expect(camera).toMatchObject({
      id: "cam-1",
      label: "机位1",
      position: [0, 1.6, 4],
      fov: 50,
      aspectRatio: "9:16",
      lookAt: "char-a",
    });
    for (let i = 0; i < 3; i++) expect(camera.target[i]).toBeCloseTo(target[i], 8);
    expect(camera.yaw).toBeUndefined();
    expect(camera.pitch).toBeUndefined();
    expect(camera.keys?.map((key) => key.t)).toEqual([0, 2]);
  });

  test("道具映射到 props：形状、位置、旋转弧度、尺寸与隐藏状态", () => {
    const state = migrateDirectorScene(sampleScene());
    expect(state.props).toHaveLength(1);
    expect(state.props[0]).toMatchObject({
      id: "prop-1",
      label: "桌子1",
      kind: "table",
      position: [2, 0, -1.5],
      rotation: [0, 45 * DEG, 0],
      size: [1.6, 0.75, 0.9],
      visible: false,
    });
    expect(state.props[0].color).toMatch(/^#/);
  });

  test("缩略图与旧姿势全部有对应关系", () => {
    const state = migrateDirectorScene(sampleScene());
    expect(state.thumb).toEqual({ assetId: "12", url: "/files/12" });
    expect(STAGE3D_POSE_PRESET.stand).toBe("idle");
    expect(STAGE3D_POSE_PRESET.walk).toBe("walk");
    expect(STAGE3D_POSE_PRESET.talk).toBe("dialogue");
    expect(STAGE3D_POSE_PRESET.sit).toBe("sit");
    expect(STAGE3D_POSE_PRESET.point).toBe("point");
    expect(STAGE3D_POSE_PRESET.crouch).toBe("crouch");
    expect(STAGE3D_POSE_PRESET.lying).toBe("lying");
    expect(STAGE3D_POSE_PRESET.armsCrossed).toBe("armsCrossed");
  });

  test("倒地姿势保留为 lying，体型缩放只按最终身高生效一次", () => {
    const scene = sampleScene();
    scene.characters[0].pose = "lying";
    scene.characters[0].scale = 1.2;
    const migrated = migrateDirectorScene(scene);
    expect(migrated.actors[0]).toMatchObject({
      posePreset: "lying",
      legacyPose: "lying",
      uniformScale: 1.2,
      height: 1.68 * 1.2,
    });
    const normalized = normalizeStage3D(migrated);
    expect(normalized?.actors[0].height).toBeCloseTo(1.68 * 1.2, 8);
    expect(normalized?.actors[0].uniformScale).toBe(1.2);
  });
});

describe("normalizeStage3D 规整（严格 v2）", () => {
  test("合法状态规整后保持等价，关键帧按时间排序", () => {
    const migrated = migrateDirectorScene(sampleScene());
    const normalized = normalizeStage3D(JSON.parse(JSON.stringify(migrated)));
    expect(normalized).toBeDefined();
    expect(normalized?.version).toBe(2);
    expect(normalized?.actors[0].keys?.map((key) => key.t)).toEqual([0, 1]);
    expect(normalized?.cameras[0].keys?.map((key) => key.t)).toEqual([0, 2]);
    expect(normalized?.duration).toBe(8);
  });

  test("版本不对、结构损坏或 v1 原文都不走当前规整", () => {
    expect(normalizeStage3D(null)).toBeUndefined();
    expect(normalizeStage3D({ version: 99, actors: [], cameras: [], props: [] })).toBeUndefined();
    expect(normalizeStage3D(v1Raw())).toBeUndefined();
    expect(
      normalizeStage3D({ version: 2, duration: "x", actors: [], cameras: [], props: [] }),
    ).toBeUndefined();
  });

  test("越界时长夹回 1–15 秒，当前机位失效时回落到第一台", () => {
    const base = migrateDirectorScene(sampleScene());
    const normalized = normalizeStage3D({
      ...base,
      duration: 99,
      activeCameraId: "missing",
    });
    expect(normalized?.duration).toBe(15);
    expect(normalized?.activeCameraId).toBe("cam-1");
  });

  test("重复 id 的条目、坏条目与超过上限的条目被过滤", () => {
    const base = migrateDirectorScene(sampleScene());
    const normalized = normalizeStage3D({
      ...base,
      actors: [
        base.actors[0],
        { ...base.actors[0], label: "重复 id" },
        { id: "bad", label: "坏站位", position: ["x", 0, 0] },
        ...Array.from({ length: 10 }, (_, i) => ({ ...base.actors[0], id: `extra-${i}` })),
      ],
    });
    expect(normalized?.actors).toHaveLength(8);
    expect(normalized?.actors[0].label).toBe("女主");
  });

  test("负时间、字符串坐标或缺字段的关键帧被剔除", () => {
    const base = migrateDirectorScene(sampleScene());
    const normalized = normalizeStage3D({
      ...base,
      actors: [
        {
          ...base.actors[0],
          keys: [
            { t: -1, x: 0, z: 0, yaw: 0, ease: "smooth" },
            { t: 0, x: "bad", z: 0, yaw: 0, ease: "smooth" },
            { t: 1, x: 0, z: 0, ease: "smooth" },
            { t: 0.5, x: 1, z: 2, yaw: 30, ease: "smooth" },
          ],
        },
      ],
      cameras: [
        {
          ...base.cameras[0],
          keys: [
            { t: -1, x: 0, y: 1, z: 4, yaw: 0, pitch: 0, fov: 50, ease: "smooth" },
            { t: 0, x: 0, y: "1", z: 4, yaw: 0, pitch: 0, fov: 50, ease: "smooth" },
            { t: 1, x: 0, y: 1, z: 4, yaw: 0, pitch: 0, fov: 50, ease: "smooth" },
          ],
        },
      ],
    });
    expect(normalized?.actors[0].keys?.map((key) => key.t)).toEqual([0.5]);
    expect(normalized?.cameras[0].keys?.map((key) => key.t)).toEqual([1]);
  });

  test("lookAt、开始机位、结束机位与快照相机缺少引用时清除", () => {
    const base = migrateDirectorScene(sampleScene());
    const bad = normalizeStage3D({
      ...base,
      actors: [{ ...base.actors[0], id: "actor-1" }],
      cameras: [{ ...base.cameras[0], id: "camera-1", lookAt: "missing" }],
      activeCameraId: "camera-1",
      startCameraId: "missing",
      endCameraId: "camera-1",
      snapshots: [
        {
          id: "s1",
          cameraId: "missing",
          label: "坏快照",
          assetId: "9",
          createdAt: "2026-12-18T00:00:00Z",
        },
        {
          id: "s2",
          cameraId: "camera-1",
          label: "好快照",
          assetId: "10",
          createdAt: "2026-12-18T00:00:00Z",
        },
      ],
    });
    expect(bad?.cameras[0].lookAt).toBeUndefined();
    expect(bad?.startCameraId).toBeUndefined();
    expect(bad?.endCameraId).toBe("camera-1");
    expect(bad?.snapshots?.map((item) => item.id)).toEqual(["s2"]);

    const good = normalizeStage3D({
      ...base,
      actors: [{ ...base.actors[0], id: "actor-1" }],
      cameras: [{ ...base.cameras[0], id: "camera-1", lookAt: "actor-1" }],
      activeCameraId: "camera-1",
      startCameraId: "camera-1",
      endCameraId: "camera-1",
    });
    expect(good?.cameras[0].lookAt).toBe("actor-1");
    expect(good?.startCameraId).toBe("camera-1");
    expect(good?.endCameraId).toBe("camera-1");
  });

  test("v2 不保留任何相对路径字段，只接受资产 ID", () => {
    const base = migrateDirectorScene(sampleScene());
    const normalized = normalizeStage3D({
      ...base,
      glbRelativePath: "/assets/77",
      backdropImagePath: "/files/88",
      glbAssetId: "77",
      backdropAssetId: "88",
      cameras: [
        {
          ...base.cameras[0],
          lastCaptureUrl: "/files/33.png",
          lastCapturePath: "/files/33.png",
          lastCaptureAssetId: "33",
        },
      ],
    });
    expect(normalized).toMatchObject({ glbAssetId: "77", backdropAssetId: "88" });
    expect(normalized).not.toHaveProperty("glbRelativePath");
    expect(normalized).not.toHaveProperty("backdropImagePath");
    expect(normalized?.cameras[0]).toMatchObject({ lastCaptureAssetId: "33" });
    expect(normalized?.cameras[0]).not.toHaveProperty("lastCaptureUrl");
    expect(normalized?.cameras[0]).not.toHaveProperty("lastCapturePath");
  });

  test("自定义画幅：2.39:1 与数字比例可规整，超界比例回退 16:9", () => {
    const base = migrateDirectorScene(sampleScene());
    const custom = normalizeStage3D({
      ...base,
      cameras: [{ ...base.cameras[0], aspectRatio: "2.39:1" }],
    });
    expect(custom?.cameras[0].aspectRatio).toBeCloseTo(2.39, 8);

    const numeric = normalizeStage3D({
      ...base,
      cameras: [{ ...base.cameras[0], aspectRatio: 1.85 }],
    });
    expect(numeric?.cameras[0].aspectRatio).toBe(1.85);

    const fallback = normalizeStage3D({
      ...base,
      cameras: [{ ...base.cameras[0], aspectRatio: 999 }],
    });
    expect(fallback?.cameras[0].aspectRatio).toBe("16:9");
  });

  test("缓动字段只接受已知枚举；未知值省略而不是落盘", () => {
    const base = migrateDirectorScene(sampleScene());
    expect(normalizeStage3D({ ...base, cameraMoveEasing: "linear" })?.cameraMoveEasing).toBe(
      "linear",
    );
    expect(normalizeStage3D({ ...base, cameraMoveEasing: "bounce" })).not.toHaveProperty(
      "cameraMoveEasing",
    );
  });
});

describe("v1 与参考格式迁移入口", () => {
  test("v1 原文转成 v2：target、scale、assetPath、相对路径与旧姿势都被正确适配", () => {
    const raw = v1Raw();
    const before = structuredClone(raw);
    const migrated = migrateStage3DInput(raw);
    expect(raw).toEqual(before);
    expect(migrated?.version).toBe(2);
    expect(migrated).toMatchObject({
      presetId: "p1",
      cameraMoveEasing: "linear",
      glbAssetId: "77",
      backdropAssetId: "88",
    });
    expect(migrated).not.toHaveProperty("glbRelativePath");
    expect(migrated).not.toHaveProperty("backdropImagePath");
    expect(migrated).not.toHaveProperty("unknownTopField");
    expect(migrated?.actors[0]).toMatchObject({
      id: "a1",
      posePreset: "lying",
      legacyPose: "lying",
      uniformScale: 1.1,
      height: 1.68 * 1.1,
      figureModel: "female",
    });
    const camera = migrated?.cameras[0] as Record<string, unknown>;
    const target = cameraTargetFromAngles([0, 1.6, 4], 15, -5);
    const targetOut = camera.target as [number, number, number];
    for (let i = 0; i < 3; i++) expect(targetOut[i]).toBeCloseTo(target[i], 8);
    expect(camera.yaw).toBeUndefined();
    expect(camera.pitch).toBeUndefined();
    expect(camera).toMatchObject({ lookAt: "a1", lastCaptureAssetId: "33" });
    expect(migrated?.props[0]).toMatchObject({
      size: [2, 0.5, 1],
      glbAssetId: "55",
    });
    expect(migrated?.snapshots?.[0]).toMatchObject({ id: "s1", assetId: "66" });
  });

  test("v2 里被旧适配折叠的姿势可恢复为精确 legacyPose；用户主动改过的姿势保持", () => {
    const raw = v1Raw();
    const folded = raw.actors[0];
    const migrated = migrateStage3DInput(raw);
    expect(migrated?.actors[0].posePreset).toBe("lying");

    const chosen = migrateStage3DInput({
      ...raw,
      actors: [{ ...folded, posePreset: "sit" }],
    });
    expect(chosen?.actors[0].posePreset).toBe("sit");
    expect(chosen?.actors[0].legacyPose).toBe("lying");
  });

  test("参考格式（缺少 version）的 target、custom aspect 与外部路径策略", () => {
    const migrated = migrateStage3DInput({
      duration: 5,
      activeCameraId: "c1",
      actors: [
        {
          id: "a1",
          label: "角色",
          position: [0, 0, 0],
          rotationY: 0,
          height: 1.78,
          posePreset: "wave",
          keys: [],
        },
      ],
      cameras: [
        {
          id: "c1",
          label: "机位",
          position: [0, 1.6, 4],
          target: [0, 1.3, 0],
          fov: 50,
          aspectRatio: "2.39:1",
          keys: [],
        },
      ],
      props: [
        {
          id: "g1",
          kind: "glb",
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          glbRelativePath: "models/unsafe.glb",
        },
      ],
    });
    expect(migrated?.version).toBe(2);
    expect(migrated?.cameras[0]).toMatchObject({ target: [0, 1.3, 0] });
    expect(migrated?.cameras[0].aspectRatio).toBeCloseTo(2.39, 8);
    expect(migrated?.props[0].glbAssetId).toBeUndefined();
    expect(migrated?.props[0]).not.toHaveProperty("glbRelativePath");
  });

  test("未知版本与坏输入不自动改写", () => {
    expect(
      migrateStage3DInput({ version: 3, duration: 5, actors: [], cameras: [], props: [] }),
    ).toBeUndefined();
    expect(migrateStage3DInput({ version: 1, duration: 5 })).toBeUndefined();
    expect(migrateStage3DInput(null)).toBeUndefined();
  });
});

describe("旧场景迁移前的形状校验", () => {
  test("缺字段旧场景直接迁移与 ensureStage3D 都回退到可用场景，不产生 NaN", () => {
    const broken = {
      version: 1,
      duration: 6,
      characters: [{ id: "bad" }],
      props: [],
      cameras: [],
      activeCameraId: "missing",
    } as unknown as DirectorScene;
    const views = [migrateDirectorScene(broken), ensureStage3D({ scene: broken })];
    for (const state of views) {
      expect(state).toBeDefined();
      if (!state) continue;
      expect(state.actors.length).toBeGreaterThan(0);
      expect(Number.isFinite(state.actors[0].height)).toBe(true);
      expect(Number.isFinite(state.actors[0].rotationY)).toBe(true);
      expect(state.cameras.length).toBeGreaterThan(0);
      expect(state.activeCameraId).toBe(state.cameras[0].id);
      expect(state.cameras[0].lookAt).toBe(state.actors[0].id);
    }
  });

  test("直接迁移校验旧场景机位引用并剔除坏帧", () => {
    const scene = sampleScene();
    scene.cameras[0].lookAt = "missing";
    scene.activeCameraId = "missing";
    scene.cameras[0].keys = [
      { ...scene.cameras[0], t: -1, ease: "smooth" },
      { ...scene.cameras[0], t: 1, ease: "smooth" },
      { ...scene.cameras[0], t: 2, y: "bad", ease: "smooth" },
    ];
    const state = migrateDirectorScene(scene);
    expect(state.cameras[0].lookAt).toBeUndefined();
    expect(state.activeCameraId).toBe("cam-1");
    expect(state.cameras[0].keys?.map((key) => key.t)).toEqual([1]);
  });
});

describe("ensureStage3D / inspectStoredStage3D", () => {
  test("已有合法 v2 时直接规整使用", () => {
    const migrated = migrateDirectorScene(sampleScene());
    const stage3d = { ...migrated, duration: 10 };
    expect(ensureStage3D({ scene: sampleScene(), stage3d })).toEqual(normalizeStage3D(stage3d));
  });

  test("缺少 stage3d 时从 data.scene 迁移", () => {
    const scene = sampleScene();
    expect(ensureStage3D({ scene })).toEqual(migrateDirectorScene(scene));
  });

  test("v1 只在内存中转成 v2 视图，原文不被修改", () => {
    const raw = v1Raw();
    const before = structuredClone(raw);
    const inspected = inspectStoredStage3D(raw);
    expect(inspected.kind).toBe("v1");
    if (inspected.kind === "v1") expect(inspected.raw).toEqual(before);
    const view = ensureStage3D({ scene: sampleScene(), stage3d: raw });
    expect(view?.version).toBe(2);
    expect(raw).toEqual(before);
  });

  test("未知版本或损坏结构：保留原文，返回只读信息，不生成默认舞台", () => {
    const unknown = { version: 99, duration: 5, custom: { keep: true } };
    const inspected = inspectStoredStage3D(unknown);
    expect(inspected).toEqual({ kind: "unsupported", raw: unknown });
    expect(inspectStoredStage3D("broken")).toEqual({ kind: "unsupported", raw: "broken" });
    expect(ensureStage3D({ scene: sampleScene(), stage3d: unknown })).toBeUndefined();
    expect(isStage3DState(unknown)).toBe(false);
  });

  test("既没有 stage3d 也没有场景时给出可用的默认 v2 场景", () => {
    const state = ensureStage3D({});
    expect(state?.version).toBe(2);
    expect(state?.actors.length).toBeGreaterThan(0);
    expect(state?.cameras.length).toBeGreaterThan(0);
    expect(isStage3DState(state)).toBe(true);
  });
});
