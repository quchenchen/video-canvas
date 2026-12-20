import { describe, expect, test } from "bun:test";

import type { DirectorScene, Stage3DState } from "@/types";
import {
  STAGE3D_SAVE_LABELS,
  canonicalStage3DContent,
  hasEffectiveStage3DChange,
  resolveStage3DSaveStatus,
  stage3DBaseline,
  stage3DEditRule,
  stage3DEditRuleFor,
  stage3DStoredKind,
} from "@/utils/stage3d/session";
import { migrateDirectorScene } from "@/utils/stage3d/migrate";

function defaultScene(): DirectorScene {
  return {
    version: 1,
    duration: 5,
    activeCameraId: "c1",
    characters: [
      {
        id: "a1",
        name: "角色",
        color: "#d4d4d8",
        model: "male",
        pose: "stand",
        x: 0,
        z: 0,
        yaw: 0,
        scale: 1,
        keys: [],
      },
    ],
    props: [{ id: "p1", name: "桌子", shape: "table", x: 1, z: 1, yaw: 0, w: 1, h: 1, d: 1 }],
    cameras: [
      {
        id: "c1",
        name: "机位1",
        x: 0,
        y: 2,
        z: 5,
        yaw: 0,
        pitch: 0,
        fov: 50,
        aspect: "16:9",
        keys: [],
      },
    ],
  };
}

function state(): Stage3DState {
  return migrateDirectorScene(defaultScene());
}

describe("stage3d 编辑边界矩阵（D2.A）", () => {
  test("只有旧 scene：旧编辑器可写旧结构，新工作台首次有效修改才迁移", () => {
    const legacy = { scene: defaultScene() };
    expect(stage3DStoredKind(legacy)).toBe("legacy");
    expect(stage3DEditRuleFor(legacy, "legacy")).toEqual({
      editable: true,
      writeMode: "legacy-scene",
    });
    expect(stage3DEditRuleFor(legacy, "workbench")).toEqual({
      editable: true,
      writeMode: "first-edit-migrate",
    });
  });

  test("已有 v1：旧编辑器无权写入，能无损处理 v1 的新工作台升级写 v2", () => {
    const v1 = { version: 1, duration: 5, activeCameraId: "", actors: [], cameras: [], props: [] };
    const data = { scene: defaultScene(), stage3d: v1 };
    expect(stage3DStoredKind(data)).toBe("v1");
    expect(stage3DEditRuleFor(data, "legacy")).toEqual({ editable: false, writeMode: "none" });
    expect(stage3DEditRuleFor(data, "workbench")).toEqual({
      editable: true,
      writeMode: "upgrade-v1",
    });
  });

  test("已升级 v2：旧编辑器只读，新工作台直接编辑当前版本", () => {
    const data = { scene: defaultScene(), stage3d: state() };
    expect(stage3DStoredKind(data)).toBe("v2");
    expect(stage3DEditRuleFor(data, "legacy")).toEqual({ editable: false, writeMode: "none" });
    expect(stage3DEditRuleFor(data, "workbench")).toEqual({
      editable: true,
      writeMode: "current",
    });
  });

  test("未知版本或损坏原文：两个编辑器都只读，不降级", () => {
    for (const broken of [
      { version: 99, duration: 5, actors: [], cameras: [], props: [] },
      { version: 2, duration: "bad", actors: [], cameras: [], props: [] },
      "broken",
      null,
    ]) {
      const data = { scene: defaultScene(), stage3d: broken };
      expect(stage3DStoredKind(data)).toBe("unsupported");
      expect(stage3DEditRuleFor(data, "legacy")).toEqual({ editable: false, writeMode: "none" });
      expect(stage3DEditRuleFor(data, "workbench")).toEqual({
        editable: false,
        writeMode: "none",
      });
    }
    expect(stage3DEditRule("unsupported", "legacy")).toEqual({
      editable: false,
      writeMode: "none",
    });
    expect(stage3DEditRule("unsupported", "workbench")).toEqual({
      editable: false,
      writeMode: "none",
    });
  });
});

describe("stage3d 有效修改边界（D2.B）", () => {
  test("只切当前机位或更新缩略图不算有效修改", () => {
    const baseline = state();
    const activeCamera = { ...baseline, activeCameraId: "another-camera" };
    expect(hasEffectiveStage3DChange(baseline, activeCamera)).toBe(false);
    const thumb = { ...baseline, thumb: { assetId: "9", url: "/files/9/thumb.jpg" } };
    expect(hasEffectiveStage3DChange(baseline, thumb)).toBe(false);
    expect(hasEffectiveStage3DChange(baseline, baseline)).toBe(false);
  });

  test("拖动后回到原位、字段顺序不同不算修改；实际改动算修改", () => {
    const baseline = state();
    const moved = {
      ...baseline,
      actors: baseline.actors.map((actor, index) =>
        index === 0 ? { ...actor, position: [2, 0, 0] as [number, number, number] } : actor,
      ),
    };
    expect(hasEffectiveStage3DChange(baseline, moved)).toBe(true);
    expect(
      hasEffectiveStage3DChange(baseline, JSON.parse(JSON.stringify(baseline)) as Stage3DState),
    ).toBe(false);

    const reordered = Object.fromEntries(
      Object.entries(baseline).reverse(),
    ) as unknown as Stage3DState;
    expect(canonicalStage3DContent(baseline)).toBe(canonicalStage3DContent(reordered));
    expect(hasEffectiveStage3DChange(baseline, reordered)).toBe(false);
  });

  test("人物、机位、道具、灯光、关键帧的改动都算有效修改", () => {
    const baseline = state();
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline,
        cameras: baseline.cameras.map((camera) => ({ ...camera, fov: 35 })),
      }),
    ).toBe(true);
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline,
        props: baseline.props.map((prop) => ({ ...prop, size: [2, 1, 1] })),
      }),
    ).toBe(true);
    expect(hasEffectiveStage3DChange(baseline, { ...baseline, lightingPreset: "studio" })).toBe(
      true,
    );
    expect(hasEffectiveStage3DChange(baseline, { ...baseline, duration: 8 })).toBe(true);
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline,
        cameras: baseline.cameras.map((camera) => ({
          ...camera,
          keys: [{ ...sampleCameraKey(camera), t: 1, ease: "smooth" }],
        })),
      }),
    ).toBe(true);
  });

  test("空场景保持为空，不因默认场景变成含默认人物和机位", () => {
    const empty: DirectorScene = {
      version: 1,
      duration: 5,
      activeCameraId: "",
      characters: [],
      props: [],
      cameras: [],
    };
    const baseline = stage3DBaseline({ scene: empty });
    expect(baseline?.actors).toEqual([]);
    expect(baseline?.cameras).toEqual([]);
    expect(baseline?.props).toEqual([]);
    expect(hasEffectiveStage3DChange(baseline, baseline)).toBe(false);
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline!,
        actors: [
          {
            id: "a1",
            label: "角色",
            color: "#d4d4d8",
            position: [0, 0, 0],
            rotationY: 0,
            height: 1.7,
            posePreset: "idle",
            figureModel: "male",
          },
        ],
      }),
    ).toBe(true);
  });

  test("旧场景迁移视图作为基线：仅切机位不算修改，移动人物才算；未知原文没有基线", () => {
    const raw = { scene: defaultScene() };
    const baseline = stage3DBaseline(raw);
    expect(baseline).toBeDefined();
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline!,
        activeCameraId: "",
      }),
    ).toBe(false);
    expect(
      hasEffectiveStage3DChange(baseline, {
        ...baseline!,
        actors: baseline!.actors.map((actor) => ({
          ...actor,
          position: [3, 0, -1] as [number, number, number],
        })),
      }),
    ).toBe(true);
    expect(stage3DBaseline({ stage3d: { version: 99 } })).toBeUndefined();
    expect(hasEffectiveStage3DChange(undefined, baseline)).toBe(true);
    expect(hasEffectiveStage3DChange(undefined, undefined)).toBe(false);
  });
});

function sampleCameraKey(camera: Stage3DState["cameras"][number]) {
  return {
    x: camera.position[0],
    y: camera.position[1],
    z: camera.position[2],
    yaw: 0,
    pitch: 0,
    fov: camera.fov,
  };
}

describe("stage3d 保存状态（D2.F / D8）", () => {
  const clean = { editorDirty: false, unconfirmed: false };

  test("没有未同步内容才是服务端已确认", () => {
    expect(resolveStage3DSaveStatus(clean)).toBe("confirmed");
  });

  test("编辑器里还没写进节点是本地草稿；写完节点等待服务端是等待同步", () => {
    expect(resolveStage3DSaveStatus({ ...clean, editorDirty: true })).toBe("local-draft");
    expect(resolveStage3DSaveStatus({ editorDirty: true, unconfirmed: true, inFlight: true })).toBe(
      "local-draft",
    );
    expect(resolveStage3DSaveStatus({ ...clean, unconfirmed: true })).toBe("pending-sync");
  });

  test("云端请求在途显示保存中，失败显示保存失败", () => {
    expect(resolveStage3DSaveStatus({ ...clean, unconfirmed: true, inFlight: true })).toBe(
      "syncing",
    );
    expect(
      resolveStage3DSaveStatus({ ...clean, unconfirmed: true, inFlight: true, failed: true }),
    ).toBe("failed");
  });

  test("冲突与场景过大优先，且超限不算已确认", () => {
    expect(
      resolveStage3DSaveStatus({
        editorDirty: true,
        unconfirmed: true,
        inFlight: true,
        failed: true,
        conflict: true,
      }),
    ).toBe("conflict");
    expect(
      resolveStage3DSaveStatus({ ...clean, tooLarge: true, failed: true, conflict: false }),
    ).toBe("too-large");
  });

  test("每种保存状态都有顶栏文案", () => {
    expect(Object.values(STAGE3D_SAVE_LABELS)).toEqual([
      "本地草稿",
      "等待同步",
      "保存中",
      "已确认",
      "保存失败",
      "保存冲突",
      "场景过大未保存",
    ]);
  });
});
