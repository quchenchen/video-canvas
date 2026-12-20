import { describe, expect, test } from "bun:test";

import { useDirectorStore } from "@/store/director";
import type { DirectorScene } from "@/types";
import { createDefaultScene } from "@/utils/director/scene";
import {
  editorContentKey,
  editorExtrasFromStage3D,
  editorSceneFromStage3D,
  resolveEditorData,
  stage3DFromEditorScene,
} from "@/utils/stage3d/editor-scene";
import { migrateDirectorScene } from "@/utils/stage3d/migrate";

const sceneWithCamera = (): DirectorScene =>
  createDefaultScene(() => {
    let n = 0;
    return `id${++n}`;
  });

function baseStage3D() {
  const base = migrateDirectorScene(sceneWithCamera());
  return {
    ...base,
    lightingPreset: "golden" as const,
    keyLightAngle: 30,
    ambientIntensity: 0.7,
    showGrid: false,
    scenePrompt: "雨夜街头",
    backdropAssetId: "88",
    glbAssetId: "77",
    cameraMoveEasing: "linear" as const,
    startCameraId: base.cameras[0]?.id,
    endCameraId: base.cameras[0]?.id,
    snapshots: [
      {
        id: "s1",
        cameraId: base.cameras[0].id,
        label: "快照",
        assetId: "99",
        createdAt: "2026-12-19T00:00:00Z",
      },
    ],
  };
}

describe("Stage3D 与编辑器场景适配", () => {
  test("打开 v2：原样加载独有字段，往返不产生无效修改", () => {
    const base = baseStage3D();
    const resolved = resolveEditorData({ stage3d: base });
    expect(resolved.kind).toBe("v2");
    expect(resolved.readOnlyReason).toBeNull();
    expect(resolved.extras.lightingPreset).toBe("golden");
    expect(resolved.extras.scenePrompt).toBe("雨夜街头");
    expect(resolved.extras.backdropAssetId).toBe("88");
    expect(resolved.extras.glbAssetId).toBe("77");
    expect(resolved.extras.cameraMoveEasing).toBe("linear");
    expect(resolved.extras.snapshots).toHaveLength(1);
    expect(editorContentKey(resolved.scene, resolved.extras)).toBe(
      editorContentKey(editorSceneFromStage3D(base), editorExtrasFromStage3D(base)),
    );
    const rebuilt = stage3DFromEditorScene(base, resolved.scene, resolved.extras);
    expect(rebuilt.lightingPreset).toBe("golden");
    expect(rebuilt.backdropAssetId).toBe("88");
    expect(rebuilt.snapshots?.[0]?.assetId).toBe("99");
    expect(rebuilt.cameras[0].target).toEqual(base.cameras[0].target);
  });

  test("旧档保持原始 Scene 引用且基线可迁移；未知版本只读", () => {
    const legacy = sceneWithCamera();
    const resolved = resolveEditorData({ scene: legacy });
    expect(resolved.kind).toBe("legacy");
    expect(resolved.scene).toBe(legacy);
    expect(resolved.rule.writeMode).toBe("first-edit-migrate");
    expect(resolved.base?.version).toBe(2);

    const unknown = resolveEditorData({ scene: legacy, stage3d: { version: 9, foo: 1 } });
    expect(unknown.kind).toBe("unsupported");
    expect(unknown.readOnlyReason).toBe("unsupported");
    expect(unknown.base).toBeUndefined();
  });

  test("只改当前机位或缩略图不算有效创作修改；移动人物/改灯光算", () => {
    const base = baseStage3D();
    const scene = editorSceneFromStage3D(base);
    const extras = editorExtrasFromStage3D(base);
    const baseline = editorContentKey(scene, extras);
    expect(editorContentKey({ ...scene, activeCameraId: "" }, extras)).toBe(baseline);
    expect(editorContentKey(scene, { ...extras, thumb: { assetId: "1", url: "u" } })).toBe(
      baseline,
    );
    expect(editorContentKey(scene, { ...extras, lightingPreset: "cyber" })).not.toBe(baseline);
    const moved = { ...scene, characters: scene.characters.map((c) => ({ ...c, x: 2 })) };
    expect(editorContentKey(moved, extras)).not.toBe(baseline);
  });

  test("编辑人物位置/姿势/体型只更新对应字段，未编辑机位保留精确 target 与自定义画幅", () => {
    const base = baseStage3D();
    base.cameras[0] = { ...base.cameras[0], aspectRatio: 2.39 };
    const scene = editorSceneFromStage3D(base);
    const edited: DirectorScene = {
      ...scene,
      characters: scene.characters.map((c) => ({
        ...c,
        x: 2.5,
        pose: "lying" as const,
        scale: 1.1,
      })),
    };
    const extras = editorExtrasFromStage3D(base);
    const rebuilt = stage3DFromEditorScene(base, edited, extras);
    expect(rebuilt.actors[0].position[0]).toBe(2.5);
    expect(rebuilt.actors[0].legacyPose).toBe("lying");
    expect(rebuilt.actors[0].height).toBeCloseTo(1.78 * 1.1, 5);
    expect(rebuilt.cameras[0].target).toEqual(base.cameras[0].target);
    expect(rebuilt.cameras[0].aspectRatio).toBe(2.39);
    // 确定性：再次构建不漂移
    expect(
      stage3DFromEditorScene(
        base,
        editorSceneFromStage3D(rebuilt),
        editorExtrasFromStage3D(rebuilt),
      ),
    ).toEqual(rebuilt);
  });
});

describe("导演台 store 的 Stage3D 状态", () => {
  test("打开 v2 带独有字段；改灯光可撤销；currentStage3D 合并新值", () => {
    const base = baseStage3D();
    const store = useDirectorStore.getState();
    store.open("d1", { stage3d: base });
    expect(useDirectorStore.getState().scene?.cameras.length).toBe(1);
    useDirectorStore.getState().updateExtras({ lightingPreset: "cyber" });
    expect(useDirectorStore.getState().extras.lightingPreset).toBe("cyber");
    expect(useDirectorStore.getState().past).toHaveLength(1);
    const merged = useDirectorStore.getState().currentStage3D();
    expect(merged?.lightingPreset).toBe("cyber");
    expect(merged?.scenePrompt).toBe("雨夜街头");
    useDirectorStore.getState().undo();
    expect(useDirectorStore.getState().extras.lightingPreset).toBe("golden");
    useDirectorStore.getState().redo();
    expect(useDirectorStore.getState().extras.lightingPreset).toBe("cyber");
    useDirectorStore.getState().reset();
  });

  test("只读（共享/未知）不写入舞台", () => {
    const base = baseStage3D();
    useDirectorStore.getState().open("d2", { stage3d: base, readOnly: true });
    useDirectorStore.getState().updateExtras({ lightingPreset: "cyber" });
    useDirectorStore.getState().addObject("prop");
    useDirectorStore.getState().setDuration(8);
    expect(useDirectorStore.getState().extras.lightingPreset).toBe("golden");
    expect(useDirectorStore.getState().scene?.props).toHaveLength(0);
    expect(useDirectorStore.getState().scene?.duration).toBe(base.duration);
    expect(useDirectorStore.getState().readOnlyReason).toBe("shared");
    useDirectorStore.getState().reset();
  });

  test("旧档首次打开不写 stage3d；有效修改后可构建 v2 且保留旧 scene 恢复副本", () => {
    const legacy = sceneWithCamera();
    useDirectorStore.getState().open("d3", { scene: legacy });
    expect(useDirectorStore.getState().storedKind).toBe("legacy");
    expect(useDirectorStore.getState().baseStage3D?.version).toBe(2);
    const before = useDirectorStore.getState().currentStage3D();
    expect(before?.actors[0].position).toEqual([0, 0, 0]);
    useDirectorStore.getState().transformObject(legacy.characters[0].id, { x: 1.5 });
    useDirectorStore.getState().startGesture();
    useDirectorStore.getState().endGesture();
    const after = useDirectorStore.getState().currentStage3D();
    expect(after?.actors[0].position[0]).toBe(1.5);
    expect(after?.version).toBe(2);
    useDirectorStore.getState().reset();
  });
});
