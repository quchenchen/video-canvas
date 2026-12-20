// 工作台 EditorScene（旧渲染模型）与 Stage3D v2 规范之间的双向适配与编辑判定。
// 纯数据模块：不依赖 React / Three.js，供 store、同步、渲染与测试共用。
// 迁移保护：所有打开/关闭本身不写节点；只有有效创作内容变化才由同步层写入 data.stage3d（保留旧 data.scene 恢复副本）。

import type {
  CameraKey,
  CharacterKey,
  DirectorCamera,
  DirectorCharacter,
  DirectorProp,
  DirectorScene,
  FigureModel,
  PoseId,
  Stage3DActor,
  Stage3DCamera,
  Stage3DPoseJoints,
  Stage3DProp,
  Stage3DPropKind,
  Stage3DSnapshot,
  Stage3DState,
  Stage3DVec3,
} from "@/types";

import { FIGURE_HEIGHT, clampFigureScale } from "@/utils/director/figure-constants";
import { createDefaultScene, normalizeScene } from "@/utils/director/scene";
import { cleanJoints } from "./joint-editor";

import {
  DEG,
  aspectRatioValue,
  cameraTargetFromAngles,
  DEFAULT_CAMERA_TARGET_DISTANCE,
} from "./camera-math";
import { STAGE3D_POSE_PRESET, ensureStage3D, inspectStoredStage3D } from "./migrate";
import type { Stage3DEditRule, Stage3DEditor, Stage3DStoredKind } from "./session";
import { stage3DEditRule } from "./session";

/** 编辑器侧 Stage3D 独有、旧 DirectorScene 不承载的字段 */
export interface EditorStageExtras {
  lightingPreset?: Stage3DState["lightingPreset"];
  keyLightAngle?: number;
  ambientIntensity?: number;
  showGrid?: boolean;
  scenePrompt?: string;
  glbAssetId?: string;
  backdropAssetId?: string;
  /** 人物关节微调（按人物 id）：缺省或 null 都表示没有微调，打开时由基线播种 */
  actorJoints?: Record<string, Stage3DPoseJoints | null>;
  startCameraId?: string;
  endCameraId?: string;
  cameraMoveEasing?: Stage3DState["cameraMoveEasing"];
  snapshots: Stage3DSnapshot[];
  thumb?: { assetId: string; url: string };
}

export const EMPTY_EXTRAS: EditorStageExtras = { snapshots: [] };

export interface DirectorEditorInput {
  scene?: DirectorScene;
  stage3d?: unknown;
  /** 共享只读预览：只展示，不保存、不支持写入 */
  readOnly?: boolean;
}

export interface ResolvedEditorData {
  kind: Stage3DStoredKind;
  rule: Stage3DEditRule;
  /** 当前可编辑的 Stage3D 基线；未知/损坏为 undefined */
  base: Stage3DState | undefined;
  scene: DirectorScene;
  extras: EditorStageExtras;
  readOnlyReason: "shared" | "unsupported" | null;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const POSE_IDS: PoseId[] = [
  "stand",
  "walk",
  "run",
  "sit",
  "crouch",
  "point",
  "armsCrossed",
  "wave",
  "talk",
  "raiseHand",
  "lookBack",
  "lying",
];

function legacyPoseOf(actor: Stage3DActor): PoseId {
  if (actor.legacyPose && POSE_IDS.includes(actor.legacyPose)) return actor.legacyPose;
  const matched = POSE_IDS.find((pose) => STAGE3D_POSE_PRESET[pose] === actor.posePreset);
  return matched ?? "stand";
}

/** 目标点 → 旧导演台 yaw/pitch（度） */
export function cameraAnglesFromTarget(
  position: readonly [number, number, number],
  target: readonly [number, number, number],
): { yaw: number; pitch: number } {
  const dx = target[0] - position[0];
  const dy = target[1] - position[1];
  const dz = target[2] - position[2];
  return {
    yaw: Math.atan2(dx, -dz) / DEG,
    pitch: Math.atan2(dy, Math.hypot(dx, dz)) / DEG,
  };
}

const angleClose = (left: number, right: number) => Math.abs(left - right) < 1e-6;
const vecClose = (left: Stage3DVec3, right: Stage3DVec3) =>
  left.every((v, i) => Math.abs(v - right[i]) < 1e-6);
const targetDistance = (camera: Stage3DCamera) => {
  const distance = Math.hypot(
    camera.target[0] - camera.position[0],
    camera.target[1] - camera.position[1],
    camera.target[2] - camera.position[2],
  );
  return distance > 0.001 ? distance : DEFAULT_CAMERA_TARGET_DISTANCE;
};

/** Stage3DState → 旧工作台 EditorScene（供现有视口/渲染/时间轴复用） */
export function editorSceneFromStage3D(state: Stage3DState): DirectorScene {
  return {
    version: 1,
    duration: state.duration,
    activeCameraId: state.activeCameraId,
    ...(state.thumb ? { thumb: { ...state.thumb } } : {}),
    characters: state.actors.map((actor) => ({
      id: actor.id,
      name: actor.label,
      color: actor.color,
      model: actor.figureModel ?? "male",
      pose: legacyPoseOf(actor),
      scale: actor.uniformScale ?? 1,
      x: actor.position[0],
      z: actor.position[2],
      yaw: (actor.rotationY * 180) / Math.PI,
      keys: clone(actor.keys ?? []),
      ...(actor.visible === false ? { hidden: true } : {}),
      ...(actor.locked === true ? { locked: true } : {}),
    })),
    props: state.props.map((prop) => ({
      id: prop.id,
      name: prop.label,
      shape: prop.kind as DirectorProp["shape"],
      x: prop.position[0],
      z: prop.position[2],
      yaw: prop.rotation[1] * (180 / Math.PI),
      w: prop.size[0],
      h: prop.size[1],
      d: prop.size[2],
      ...(prop.kind === "glb" && prop.glbAssetId ? { glbAssetId: prop.glbAssetId } : {}),
      ...(prop.visible === false ? { hidden: true } : {}),
      ...(prop.locked === true ? { locked: true } : {}),
    })),
    cameras: state.cameras.map((camera) => {
      const angles = cameraAnglesFromTarget(camera.position, camera.target);
      return {
        id: camera.id,
        name: camera.label,
        x: camera.position[0],
        y: camera.position[1],
        z: camera.position[2],
        yaw: angles.yaw,
        pitch: angles.pitch,
        fov: camera.fov,
        aspect: camera.aspectRatio,
        ...(camera.lookAt ? { lookAt: camera.lookAt } : {}),
        keys: clone(camera.keys ?? []) as CameraKey[],
      };
    }),
  };
}

/**
 * 把关节微调表规整为有效条目：去掉 null、空对象和全 0 字段；没有有效条目返回 undefined。
 * 内容指纹、写入与合并都走这一套规范化，避免空条目造成假修改或往返不一致。
 */
export function canonicalActorJoints(
  map: Record<string, Stage3DPoseJoints | null> | undefined,
): Record<string, Stage3DPoseJoints> | undefined {
  const out: Record<string, Stage3DPoseJoints> = {};
  for (const [actorId, joints] of Object.entries(map ?? {})) {
    const cleaned = cleanJoints(joints);
    if (cleaned) out[actorId] = cleaned;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Stage3DState → 编辑器的独有字段 */
export function editorExtrasFromStage3D(state: Stage3DState): EditorStageExtras {
  const actorJoints = canonicalActorJoints(
    Object.fromEntries(
      state.actors
        .filter((actor) => actor.poseJoints)
        .map((actor) => [actor.id, clone(actor.poseJoints!)]),
    ),
  );
  return {
    ...(state.lightingPreset ? { lightingPreset: state.lightingPreset } : {}),
    ...(state.keyLightAngle !== undefined ? { keyLightAngle: state.keyLightAngle } : {}),
    ...(state.ambientIntensity !== undefined ? { ambientIntensity: state.ambientIntensity } : {}),
    ...(state.showGrid !== undefined ? { showGrid: state.showGrid } : {}),
    ...(state.scenePrompt !== undefined ? { scenePrompt: state.scenePrompt } : {}),
    ...(state.glbAssetId ? { glbAssetId: state.glbAssetId } : {}),
    ...(state.backdropAssetId ? { backdropAssetId: state.backdropAssetId } : {}),
    ...(actorJoints ? { actorJoints } : {}),
    ...(state.startCameraId ? { startCameraId: state.startCameraId } : {}),
    ...(state.endCameraId ? { endCameraId: state.endCameraId } : {}),
    ...(state.cameraMoveEasing ? { cameraMoveEasing: state.cameraMoveEasing } : {}),
    snapshots: clone(state.snapshots ?? []),
    ...(state.thumb ? { thumb: { ...state.thumb } } : {}),
  };
}

/** 打开节点时的数据解析：未知/损坏只读，共享预览只读，其它按 D2.A 规则可编辑 */
export function resolveEditorData(input: DirectorEditorInput): ResolvedEditorData {
  const stored = inspectStoredStage3D(input.stage3d);
  const kind: Stage3DStoredKind =
    stored.kind === "none"
      ? "legacy"
      : stored.kind === "v1"
        ? "v1"
        : stored.kind === "v2"
          ? "v2"
          : "unsupported";
  const rule = stage3DEditRule(kind, "workbench");
  if (stored.kind === "unsupported") {
    const fallback = input.scene ?? createEmptyScene();
    return {
      kind,
      rule,
      base: undefined,
      scene: { ...fallback, ...(input.scene ? {} : {}) },
      extras: { ...EMPTY_EXTRAS },
      readOnlyReason: "unsupported",
    };
  }
  const base =
    stored.kind === "v2" || stored.kind === "v1"
      ? clone(stored.state)
      : ensureStage3D({ scene: input.scene, stage3d: input.stage3d });
  const state = base ?? ensureStage3D({ scene: input.scene });
  if (!state) {
    return {
      kind: "unsupported",
      rule: stage3DEditRule("unsupported", "workbench"),
      base: undefined,
      scene: input.scene ?? createEmptyScene(),
      extras: { ...EMPTY_EXTRAS },
      readOnlyReason: "unsupported",
    };
  }
  const legacyScene =
    stored.kind === "none"
      ? input.scene &&
        input.scene.version === 1 &&
        Array.isArray(input.scene.characters) &&
        Array.isArray(input.scene.props) &&
        Array.isArray(input.scene.cameras)
        ? input.scene
        : (normalizeScene(input.scene) ?? createDefaultScene())
      : undefined;
  return {
    kind,
    rule,
    base,
    scene: legacyScene ?? editorSceneFromStage3D(state),
    extras: editorExtrasFromStage3D(state),
    readOnlyReason: input.readOnly ? "shared" : null,
  };
}

function createEmptyScene(): DirectorScene {
  return { version: 1, duration: 5, activeCameraId: "", characters: [], props: [], cameras: [] };
}

function mergeActor(
  existing: Stage3DActor | undefined,
  character: DirectorCharacter,
  joints?: Stage3DPoseJoints | null,
): Stage3DActor {
  const model: FigureModel = character.model ?? "male";
  const scale = clampFigureScale(character.scale);
  let height = FIGURE_HEIGHT[model] * scale;
  if (existing && (existing.figureModel ?? "male") === model) {
    height = existing.height;
    const oldScale = existing.uniformScale ?? 1;
    if (Math.abs(oldScale - scale) > 1e-9 && oldScale > 0)
      height = (existing.height / oldScale) * scale;
  }
  const basePose = existing ? legacyPoseOf(existing) : undefined;
  const poseChanged = !existing || basePose !== character.pose;
  const keys = clone(character.keys ?? []) as CharacterKey[];
  const actor: Stage3DActor = {
    id: character.id,
    label: character.name,
    color: character.color,
    position: [character.x, existing?.position[1] ?? 0, character.z],
    rotationY: character.yaw * DEG,
    ...(existing?.rotation ? { rotation: clone(existing.rotation) } : {}),
    ...(existing?.scale ? { scale: clone(existing.scale) } : {}),
    height,
    uniformScale: scale,
    ...(character.hidden
      ? { visible: false }
      : existing?.visible === false
        ? { visible: false }
        : {}),
    ...(character.locked ? { locked: true } : existing?.locked ? { locked: true } : {}),
    posePreset:
      poseChanged || !existing ? STAGE3D_POSE_PRESET[character.pose] : existing.posePreset,
    ...(poseChanged
      ? { legacyPose: character.pose }
      : existing?.legacyPose
        ? { legacyPose: existing.legacyPose }
        : {}),
    ...(joints && Object.keys(joints).length ? { poseJoints: clone(joints) } : {}),
    ...(keys.length ? { keys } : {}),
    figureModel: model,
  };
  return actor;
}

function mergeProp(existing: Stage3DProp | undefined, prop: DirectorProp): Stage3DProp {
  const kind = prop.shape as Stage3DPropKind;
  const sameKind = existing && existing.kind === kind;
  const result: Stage3DProp = {
    id: prop.id,
    label: prop.name,
    kind,
    ...(kind === "glb" && prop.glbAssetId
      ? { glbAssetId: prop.glbAssetId }
      : sameKind && existing?.glbAssetId && kind === "glb"
        ? { glbAssetId: existing.glbAssetId }
        : {}),
    position: [prop.x, existing?.position[1] ?? 0, prop.z],
    rotation: [existing?.rotation[0] ?? 0, prop.yaw * DEG, existing?.rotation[2] ?? 0],
    size: [prop.w, prop.h, prop.d],
    ...(existing?.scale ? { scale: clone(existing.scale) } : {}),
    color: existing?.color ?? "#8796a8",
    ...(prop.hidden ? { visible: false } : existing?.visible === false ? { visible: false } : {}),
    ...(prop.locked ? { locked: true } : existing?.locked ? { locked: true } : {}),
  };
  return result;
}

function mergeCamera(existing: Stage3DCamera | undefined, camera: DirectorCamera): Stage3DCamera {
  const position: Stage3DVec3 = [camera.x, camera.y, camera.z];
  const distance = existing ? targetDistance(existing) : DEFAULT_CAMERA_TARGET_DISTANCE;
  const existingAngles =
    existing && vecClose(existing.position, position)
      ? cameraAnglesFromTarget(existing.position, existing.target)
      : undefined;
  const keepTarget =
    !!existing &&
    !!existingAngles &&
    angleClose(existingAngles.yaw, camera.yaw) &&
    angleClose(existingAngles.pitch, camera.pitch);
  const target: Stage3DVec3 =
    keepTarget && existing
      ? clone(existing.target)
      : cameraTargetFromAngles(position, camera.yaw, camera.pitch, distance);
  const keys = clone(camera.keys ?? []) as CameraKey[];
  return {
    id: camera.id,
    label: camera.name,
    position,
    target,
    fov: camera.fov,
    aspectRatio: camera.aspect,
    ...(camera.lookAt ? { lookAt: camera.lookAt } : {}),
    // v2 机位始终写出关键帧数组，静态机位和删除最后一帧后也保留空轨道。
    keys,
    ...(existing?.focalLengthMm !== undefined ? { focalLengthMm: existing.focalLengthMm } : {}),
    ...(existing?.shotPreset ? { shotPreset: existing.shotPreset } : {}),
    ...(existing?.linkedNodeId ? { linkedNodeId: existing.linkedNodeId } : {}),
    ...(existing?.lastCaptureAssetId ? { lastCaptureAssetId: existing.lastCaptureAssetId } : {}),
  };
}

/** 把当前 EditorScene + 独有字段合并回 Stage3DState：保留基线里未编辑的字段与精确值 */
export function stage3DFromEditorScene(
  base: Stage3DState,
  scene: DirectorScene,
  extras: EditorStageExtras,
): Stage3DState {
  const actors = scene.characters.map((character) =>
    mergeActor(
      base.actors.find((actor) => actor.id === character.id),
      character,
      extras.actorJoints?.[character.id],
    ),
  );
  const props = scene.props.map((prop) =>
    mergeProp(
      base.props.find((item) => item.id === prop.id),
      prop,
    ),
  );
  const cameras = scene.cameras.map((camera) =>
    mergeCamera(
      base.cameras.find((item) => item.id === camera.id),
      camera,
    ),
  );
  const thumb = extras.thumb ?? base.thumb;
  return {
    version: 2,
    duration: scene.duration,
    activeCameraId: scene.activeCameraId,
    actors,
    cameras,
    props,
    ...(base.presetId ? { presetId: base.presetId } : {}),
    ...(extras.lightingPreset ? { lightingPreset: extras.lightingPreset } : {}),
    ...(extras.showGrid !== undefined ? { showGrid: extras.showGrid } : {}),
    ...(extras.startCameraId ? { startCameraId: extras.startCameraId } : {}),
    ...(extras.endCameraId ? { endCameraId: extras.endCameraId } : {}),
    ...(extras.cameraMoveEasing ? { cameraMoveEasing: extras.cameraMoveEasing } : {}),
    ...(extras.scenePrompt !== undefined ? { scenePrompt: extras.scenePrompt } : {}),
    ...(extras.glbAssetId ? { glbAssetId: extras.glbAssetId } : {}),
    ...(extras.backdropAssetId ? { backdropAssetId: extras.backdropAssetId } : {}),
    ...(extras.keyLightAngle !== undefined ? { keyLightAngle: extras.keyLightAngle } : {}),
    ...(extras.ambientIntensity !== undefined ? { ambientIntensity: extras.ambientIntensity } : {}),
    ...(extras.snapshots.length ? { snapshots: clone(extras.snapshots) } : {}),
    ...(thumb ? { thumb: { ...thumb } } : {}),
  };
}

/** 编辑器有效创作内容指纹：忽略只影响查看的 activeCameraId 与缩略图（D2.B） */
export function editorContentKey(scene: DirectorScene, extras: EditorStageExtras): string {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key, child]) => child !== undefined && key !== "thumb")
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, child]) => [key, normalize(child)]),
      );
    }
    return value;
  };
  const { thumb: _thumb, actorJoints, ...rest } = extras;
  const canonicalJoints = canonicalActorJoints(actorJoints);
  return JSON.stringify(
    normalize({
      scene: { ...scene, activeCameraId: "", thumb: undefined },
      extras: canonicalJoints ? { ...rest, actorJoints: canonicalJoints } : rest,
    }),
  );
}

/** 共享/只读预览也按 Stage3D 数据解析；返回可直接交给 store/scene 渲染的数据 */
export function sharedDirectorScene(input: DirectorEditorInput): DirectorScene {
  return resolveEditorData({ ...input, readOnly: true }).scene;
}

export type { Stage3DEditor };
export { aspectRatioValue };
