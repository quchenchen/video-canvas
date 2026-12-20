import { describe, expect, test } from "bun:test";

import type { CanvasGraphDto } from "@/api/canvas/type";
import type { DirectorScene, Stage3DState } from "@/types";
import {
  applyCollaborationChanges,
  collaborationFieldValue,
  collaborationPreviewChanges,
  diffCollaborationGraph,
} from "@/utils/canvas/collaboration-graph";

function legacyScene(): DirectorScene {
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
    props: [],
    cameras: [
      {
        id: "c1",
        name: "机位",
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

function stage(): Stage3DState {
  return {
    version: 2,
    duration: 5,
    activeCameraId: "c1",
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
    cameras: [
      {
        id: "c1",
        label: "机位",
        position: [0, 2, 5],
        target: [0, 1, 0],
        fov: 50,
        aspectRatio: "16:9",
      },
    ],
    props: [],
  };
}

function directorNode(data: Record<string, unknown>): CanvasGraphDto["nodes"][number] {
  return {
    id: "d1",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "director", label: "导演台", ...data },
  } as CanvasGraphDto["nodes"][number];
}

function graphOf(node: CanvasGraphDto["nodes"][number]): CanvasGraphDto {
  return { nodes: [node], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
}

function movedStage(base: Stage3DState): Stage3DState {
  return {
    ...base,
    actors: base.actors.map((actor) => ({ ...actor, position: [2, 0, -1] })),
  };
}

describe("导演台协作字段支持 data.stage3d", () => {
  test("旧场景节点修改仍按 data.scene 提交", () => {
    const before = legacyScene();
    const after = { ...before, duration: 8 };
    const changes = diffCollaborationGraph(
      graphOf(directorNode({ scene: before })),
      graphOf(directorNode({ scene: after })),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].fields).toEqual({ "data.scene": after });
    expect(changes[0].fields?.["data.stage3d"]).toBeUndefined();
  });

  test("首次迁移只增补 data.stage3d，不把旧 scene 当作修改字段", () => {
    const scene = legacyScene();
    const changes = diffCollaborationGraph(
      graphOf(directorNode({ scene })),
      graphOf(directorNode({ scene, stage3d: stage() })),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].fields?.["data.stage3d"]).toEqual(stage());
    expect(changes[0].fields?.["data.scene"]).toBeUndefined();
  });

  test("已升级 v2 节点只比较 data.stage3d，不再提交或覆盖旧 data.scene 恢复副本", () => {
    const base = stage();
    const beforeScene = legacyScene();
    const afterScene = { ...beforeScene, duration: 9 };
    const changes = diffCollaborationGraph(
      graphOf(directorNode({ scene: beforeScene, stage3d: base })),
      graphOf(directorNode({ scene: afterScene, stage3d: movedStage(base) })),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].fields?.["data.stage3d"]).toEqual(movedStage(base));
    expect(changes[0].fields?.["data.scene"]).toBeUndefined();

    const onlySceneEdited = diffCollaborationGraph(
      graphOf(directorNode({ scene: beforeScene, stage3d: base })),
      graphOf(directorNode({ scene: afterScene, stage3d: base })),
    );
    expect(onlySceneEdited).toEqual([]);
  });

  test("协作增量可应用 data.stage3d；已升级节点的旧 data.scene 增量与删除舞台被忽略", () => {
    const data = { scene: legacyScene(), stage3d: stage() };
    const migrated = applyCollaborationChanges(graphOf(directorNode(data)), [
      { kind: "node", id: "d1", fields: { "data.stage3d": movedStage(stage()) } },
    ]);
    expect(applyField(migrated, "stage3d")).toEqual(movedStage(stage()));

    const oldWrite = applyCollaborationChanges(migrated, [
      { kind: "node", id: "d1", fields: { "data.scene": { ...legacyScene(), duration: 9 } } },
    ]);
    expect(applyField(oldWrite, "scene")).toEqual(legacyScene());

    const dropStage = applyCollaborationChanges(migrated, [
      { kind: "node", id: "d1", fields: { "data.stage3d": null } },
    ]);
    expect(applyField(dropStage, "stage3d")).toEqual(movedStage(stage()));
  });

  test("本地草稿预览按 data.stage3d 取值，不碰 data.scene", () => {
    const base = stage();
    const next = movedStage(base);
    const local = directorNode({ scene: legacyScene(), stage3d: next });
    const preview = collaborationPreviewChanges(
      [{ kind: "node", id: "d1", fields: { "data.stage3d": next } }],
      new Map([["d1", local]]),
    );
    expect(preview[0].fields?.["data.stage3d"]).toBe(next);
    expect(preview[0].fields?.["data.scene"]).toBeUndefined();
  });

  test("冲突与预览比较使用规范化后的 stage3d 值（不比较媒体 URL）", () => {
    const withThumb: Stage3DState = {
      ...stage(),
      thumb: { assetId: "9", url: "/files/9/thumb.jpg" },
    };
    const node = directorNode({ scene: legacyScene(), stage3d: withThumb });
    expect(collaborationFieldValue(node, "data.stage3d")).toEqual({
      ...stage(),
      thumb: { assetId: "9" },
    });
    // 旧 data.scene 在已升级节点上同样按规范化值读取
    expect(collaborationFieldValue(node, "data.scene")).toEqual(legacyScene());
  });
});

function applyField(graph: CanvasGraphDto, key: "scene" | "stage3d") {
  return (graph.nodes[0].data as unknown as Record<string, unknown>)[key];
}
