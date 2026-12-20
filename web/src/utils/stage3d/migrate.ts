// 3D 导演台数据层：旧 DirectorScene / Stage3D v1 / 参考格式 → 当前 v2 规范、读档规整与兼容入口。
// 本模块必须保持纯数据依赖：不得静态引入人台渲染模块（Three.js / GLTFLoader）。

import type {
  CameraKey,
  CharacterKey,
  DirectorScene,
  FigureModel,
  PoseId,
  PropShape,
} from "@/types";
import type {
  Stage3DActor,
  Stage3DCamera,
  Stage3DCameraAspect,
  Stage3DCameraMoveEasing,
  Stage3DPoseJoints,
  Stage3DPosePreset,
  Stage3DProp,
  Stage3DPropKind,
  Stage3DSnapshot,
  Stage3DState,
  Stage3DStoredState,
  Stage3DVec3,
} from "@/types";
import {
  DURATION_RANGE,
  DIRECTOR_LIMITS,
  createDefaultScene,
  normalizeCameraKeys,
  normalizeCharacterKeys,
  normalizeScene,
} from "@/utils/director/scene";
import { FIGURE_HEIGHT, FIGURE_MODELS, clampFigureScale } from "@/utils/director/figure-constants";

import { DEG, cameraTargetFromAngles } from "./camera-math";

export { DEG };

/** 旧导演台姿势 → Stage3D 姿势预设（保留精确姿势，不把倒地等折叠为通用 action） */
export const STAGE3D_POSE_PRESET: Record<PoseId, Stage3DPosePreset> = {
  stand: "idle",
  walk: "walk",
  run: "run",
  sit: "sit",
  crouch: "crouch",
  point: "point",
  armsCrossed: "armsCrossed",
  wave: "wave",
  talk: "dialogue",
  raiseHand: "raiseHand",
  lookBack: "lookBack",
  lying: "lying",
};

/** v1 旧适配曾把部分姿势折叠为 action；升级 v2 时据此恢复精确姿势 */
const V1_POSE_PRESET: Record<PoseId, Stage3DPosePreset> = {
  ...STAGE3D_POSE_PRESET,
  armsCrossed: "action",
  wave: "action",
  raiseHand: "action",
  lookBack: "action",
  lying: "action",
};

const POSE_PRESETS = new Set<Stage3DPosePreset>([
  "idle",
  "walk",
  "run",
  "sit",
  "dialogue",
  "action",
  "crouch",
  "point",
  "stand",
  "talk",
  "armsCrossed",
  "wave",
  "raiseHand",
  "lookBack",
  "lying",
]);
const ASPECTS = new Set(["16:9", "9:16", "1:1", "4:3", "21:9"]);
const LIGHTING_PRESETS = new Set(["studio", "cyber", "golden"]);
const CAMERA_MOVE_EASINGS = new Set<Stage3DCameraMoveEasing>(["easeInOut", "linear"]);
const LEGACY_PROP_SHAPES = new Set<PropShape>([
  "box",
  "cylinder",
  "sphere",
  "plane",
  "table",
  "chair",
  "sofa",
  "bed",
  "cabinet",
  "door",
  "wall",
  "stairs",
  "car",
  "tree",
]);
const STAGE3D_PROP_KINDS = new Set<Stage3DPropKind>([
  ...LEGACY_PROP_SHAPES,
  "floor",
  "desk",
  "pillar",
  "arch",
  "glb",
]);
const LEGACY_POSES = new Set<PoseId>(Object.keys(STAGE3D_POSE_PRESET) as PoseId[]);
const DEFAULT_PROP_COLOR = "#94a3b8";
const MAX_SNAPSHOTS = 24;
const MIN_CUSTOM_ASPECT = 0.05;
const MAX_CUSTOM_ASPECT = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositive(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function asVec3(value: unknown): Stage3DVec3 | undefined {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => isFiniteNumber(item))) {
    return [value[0] as number, value[1] as number, value[2] as number];
  }
  return undefined;
}

function positiveVec3(value: unknown): Stage3DVec3 | undefined {
  const vec = asVec3(value);
  return vec?.every((item) => item > 0) ? vec : undefined;
}

/** 从旧资产路径中解析资产 ID；不合法或只是普通相对路径时返回 undefined（不猜测） */
function assetIdFromLegacyPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  if (isId(raw) && /^\d+$/.test(raw)) return raw;
  const match = raw.match(/^(?:asset:|vc-asset:|\/assets\/|\/files\/)([A-Za-z0-9_-]{1,128})$/);
  return match?.[1];
}

function normalizeAspect(value: unknown): Stage3DCameraAspect | undefined {
  if (typeof value === "string") {
    if (ASPECTS.has(value)) return value as Stage3DCameraAspect;
    const match = value.trim().match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (match) {
      const w = Number(match[1]);
      const h = Number(match[2]);
      if (w > 0 && h > 0) {
        const ratio = w / h;
        if (ratio >= MIN_CUSTOM_ASPECT && ratio <= MAX_CUSTOM_ASPECT) return ratio;
      }
    }
  }
  if (isFiniteNumber(value) && value >= MIN_CUSTOM_ASPECT && value <= MAX_CUSTOM_ASPECT) {
    return value;
  }
  return undefined;
}

function normalizeJoints(value: unknown): Stage3DPoseJoints | undefined {
  if (!isRecord(value)) return undefined;
  const joints: Stage3DPoseJoints = {};
  for (const name of [
    "headYaw",
    "headPitch",
    "torsoLean",
    "leftArmRaise",
    "rightArmRaise",
    "leftElbow",
    "rightElbow",
    "leftLegSwing",
    "rightLegSwing",
  ] as const) {
    if (isFiniteNumber(value[name])) joints[name] = value[name];
  }
  return Object.keys(joints).length ? joints : undefined;
}

function normalizeActor(value: unknown): Stage3DActor | undefined {
  if (!isRecord(value) || !isId(value.id)) return undefined;
  const position = asVec3(value.position);
  if (!position) return undefined;
  const rotation = asVec3(value.rotation);
  const scaleVec = asVec3(value.scale);
  const model: FigureModel = FIGURE_MODELS.includes(value.figureModel as FigureModel)
    ? (value.figureModel as FigureModel)
    : "male";
  const uniformScale =
    isFiniteNumber(value.uniformScale) || isFiniteNumber(value.scale)
      ? clampFigureScale(isFiniteNumber(value.uniformScale) ? value.uniformScale : value.scale)
      : undefined;
  const legacyPose = LEGACY_POSES.has(value.legacyPose as PoseId)
    ? (value.legacyPose as PoseId)
    : undefined;
  const rawPosePreset = POSE_PRESETS.has(value.posePreset as Stage3DPosePreset)
    ? (value.posePreset as Stage3DPosePreset)
    : undefined;
  let posePreset: Stage3DPosePreset = rawPosePreset ?? "idle";
  if (legacyPose && (!rawPosePreset || rawPosePreset === V1_POSE_PRESET[legacyPose])) {
    posePreset = STAGE3D_POSE_PRESET[legacyPose];
  }
  const joints = normalizeJoints(value.poseJoints);
  const keys = normalizeCharacterKeys(value.keys);
  const height = isPositive(value.height)
    ? value.height
    : FIGURE_HEIGHT[model] * (uniformScale ?? 1);
  return {
    id: value.id,
    label: typeof value.label === "string" && value.label ? value.label : "角色",
    color: typeof value.color === "string" && value.color ? value.color : "#d4d4d8",
    position,
    rotationY: isFiniteNumber(value.rotationY) ? value.rotationY : 0,
    ...(rotation ? { rotation } : {}),
    ...(scaleVec && !isFiniteNumber(value.scale) ? { scale: scaleVec } : {}),
    height,
    ...(uniformScale !== undefined ? { uniformScale } : {}),
    ...(value.visible === false ? { visible: false } : {}),
    ...(value.locked === true ? { locked: true } : {}),
    posePreset,
    ...(joints ? { poseJoints: joints } : {}),
    ...(keys.length ? { keys } : {}),
    ...(legacyPose ? { legacyPose } : {}),
    figureModel: model,
  };
}

function normalizeCamera(value: unknown): Stage3DCamera | undefined {
  if (!isRecord(value) || !isId(value.id)) return undefined;
  const position = asVec3(value.position);
  if (!position) return undefined;
  const target =
    asVec3(value.target) ??
    (isFiniteNumber(value.yaw) && isFiniteNumber(value.pitch)
      ? cameraTargetFromAngles(position, value.yaw, value.pitch)
      : undefined);
  const fov = isFiniteNumber(value.fov) ? Math.min(120, Math.max(10, value.fov)) : 50;
  const aspectRatio = normalizeAspect(value.aspectRatio ?? value.aspect) ?? "16:9";
  const optionalText = (raw: unknown) => (typeof raw === "string" && raw ? raw : undefined);
  const focalLengthMm = isPositive(value.focalLengthMm) ? value.focalLengthMm : undefined;
  const shotPreset = optionalText(value.shotPreset);
  const linkedNodeId = optionalText(value.linkedNodeId);
  const lastCaptureAssetId =
    optionalText(value.lastCaptureAssetId) ??
    assetIdFromLegacyPath(value.lastCapturePath) ??
    assetIdFromLegacyPath(value.lastCaptureUrl);
  const lookAt = optionalText(value.lookAt);
  const targetPoint: Stage3DVec3 = target ?? [position[0], position[1], position[2] - 4];
  return {
    id: value.id,
    label: typeof value.label === "string" && value.label ? value.label : "机位",
    position,
    target: targetPoint,
    fov,
    aspectRatio,
    keys: normalizeCameraKeys(value.keys),
    ...(lookAt ? { lookAt } : {}),
    ...(focalLengthMm ? { focalLengthMm } : {}),
    ...(shotPreset ? { shotPreset } : {}),
    ...(linkedNodeId ? { linkedNodeId } : {}),
    ...(lastCaptureAssetId ? { lastCaptureAssetId } : {}),
  };
}

function normalizeProp(value: unknown): Stage3DProp | undefined {
  if (!isRecord(value) || !isId(value.id)) return undefined;
  if (!STAGE3D_PROP_KINDS.has(value.kind as Stage3DPropKind)) return undefined;
  const position = asVec3(value.position);
  if (!position) return undefined;
  const scale = positiveVec3(value.scale);
  const size = positiveVec3(value.size) ?? scale ?? [1, 1, 1];
  const glbAssetId =
    typeof value.glbAssetId === "string" && isId(value.glbAssetId)
      ? value.glbAssetId
      : value.kind === "glb"
        ? assetIdFromLegacyPath(value.glbRelativePath)
        : undefined;
  return {
    id: value.id,
    label: typeof value.label === "string" && value.label ? value.label : "道具",
    kind: value.kind as Stage3DPropKind,
    ...(glbAssetId ? { glbAssetId } : {}),
    position,
    rotation: asVec3(value.rotation) ?? [0, 0, 0],
    size,
    ...(scale ? { scale } : {}),
    color: typeof value.color === "string" && value.color ? value.color : DEFAULT_PROP_COLOR,
    ...(value.visible === false ? { visible: false } : {}),
    ...(value.locked === true ? { locked: true } : {}),
  };
}

function normalizeSnapshot(value: unknown): Stage3DSnapshot | undefined {
  if (!isRecord(value) || !isId(value.id) || !isId(value.cameraId)) return undefined;
  const assetId = isId(value.assetId) ? value.assetId : assetIdFromLegacyPath(value.assetPath);
  if (!assetId) return undefined;
  const label = typeof value.label === "string" && value.label ? value.label : "快照";
  if (typeof value.createdAt !== "string" || !value.createdAt) return undefined;
  return {
    id: value.id,
    cameraId: value.cameraId,
    label,
    assetId,
    createdAt: value.createdAt,
  };
}

function uniqueById<T extends { id: string }>(
  values: unknown[],
  normalize: (value: unknown) => T | undefined,
  limit: number,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const raw of values) {
    const item = normalize(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function normalizeSnapshotList(raw: unknown, cameraIds: Set<string>): Stage3DSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Stage3DSnapshot[] = [];
  for (const item of raw) {
    const snapshot = normalizeSnapshot(item);
    if (!snapshot || seen.has(snapshot.id) || !cameraIds.has(snapshot.cameraId)) continue;
    seen.add(snapshot.id);
    out.push(snapshot);
    if (out.length >= MAX_SNAPSHOTS) break;
  }
  return out;
}

function normalizeThumb(value: unknown): Stage3DState["thumb"] | undefined {
  if (!isRecord(value) || !isId(value.assetId) || typeof value.url !== "string" || !value.url) {
    return undefined;
  }
  return { assetId: value.assetId, url: value.url };
}

/**
 * 规整当前规范 v2。只接受 version === 2；旧 v1 请先走 migrateStage3DInput。
 * 顶层结构不对返回 undefined，坏条目丢弃，引用失效时清除或回退。
 */
export function normalizeStage3D(raw: unknown): Stage3DState | undefined {
  if (!isRecord(raw) || raw.version !== 2 || !isFiniteNumber(raw.duration)) return undefined;
  if (!Array.isArray(raw.actors) || !Array.isArray(raw.cameras) || !Array.isArray(raw.props)) {
    return undefined;
  }
  // 缺省关键帧表示静态机位，损坏的轨道不能当作空轨道再写回。
  if (
    [...raw.actors, ...raw.cameras].some(
      (row) => isRecord(row) && row.keys !== undefined && !Array.isArray(row.keys),
    )
  )
    return undefined;
  const actors = uniqueById(raw.actors, normalizeActor, DIRECTOR_LIMITS.characters);
  const cameras = uniqueById(raw.cameras, normalizeCamera, DIRECTOR_LIMITS.cameras);
  const props = uniqueById(raw.props, normalizeProp, DIRECTOR_LIMITS.props);
  const duration = Math.min(
    DURATION_RANGE.max,
    Math.max(DURATION_RANGE.min, Math.round(raw.duration * 2) / 2),
  );
  const actorIds = new Set(actors.map((actor) => actor.id));
  const cameraIds = new Set(cameras.map((camera) => camera.id));
  for (const camera of cameras) {
    if (camera.lookAt !== undefined && !actorIds.has(camera.lookAt)) delete camera.lookAt;
  }
  const activeCameraId =
    typeof raw.activeCameraId === "string" && cameraIds.has(raw.activeCameraId)
      ? raw.activeCameraId
      : (cameras[0]?.id ?? "");
  const state: Stage3DState = {
    version: 2,
    duration,
    activeCameraId,
    actors,
    cameras,
    props,
  };
  if (typeof raw.presetId === "string" && raw.presetId) state.presetId = raw.presetId;
  if (LIGHTING_PRESETS.has(raw.lightingPreset as string)) {
    state.lightingPreset = raw.lightingPreset as Stage3DState["lightingPreset"];
  }
  if (raw.showGrid === true || raw.showGrid === false) state.showGrid = raw.showGrid;
  if (typeof raw.startCameraId === "string" && cameraIds.has(raw.startCameraId)) {
    state.startCameraId = raw.startCameraId;
  }
  if (typeof raw.endCameraId === "string" && cameraIds.has(raw.endCameraId)) {
    state.endCameraId = raw.endCameraId;
  }
  if (CAMERA_MOVE_EASINGS.has(raw.cameraMoveEasing as Stage3DCameraMoveEasing)) {
    state.cameraMoveEasing = raw.cameraMoveEasing as Stage3DCameraMoveEasing;
  }
  if (typeof raw.scenePrompt === "string") state.scenePrompt = raw.scenePrompt;
  if (isId(raw.glbAssetId)) state.glbAssetId = raw.glbAssetId;
  if (isId(raw.backdropAssetId)) state.backdropAssetId = raw.backdropAssetId;
  if (isFiniteNumber(raw.keyLightAngle)) state.keyLightAngle = raw.keyLightAngle;
  if (isFiniteNumber(raw.ambientIntensity)) state.ambientIntensity = raw.ambientIntensity;
  const snapshots = normalizeSnapshotList(raw.snapshots, cameraIds);
  if (snapshots.length) state.snapshots = snapshots;
  const thumb = normalizeThumb(raw.thumb);
  if (thumb) state.thumb = thumb;
  return state;
}

function buildStage3D(scene: DirectorScene): Stage3DState {
  const state: Stage3DState = {
    version: 2,
    duration: scene.duration,
    activeCameraId: scene.activeCameraId,
    actors: scene.characters.map((character) => {
      const model: FigureModel = character.model === "female" ? "female" : "male";
      const pose: PoseId = LEGACY_POSES.has(character.pose) ? character.pose : "stand";
      const scale = clampFigureScale(character.scale);
      const keys = normalizeCharacterKeys(character.keys);
      return {
        id: character.id,
        label: character.name,
        color: character.color,
        position: [character.x, 0, character.z],
        rotationY: character.yaw * DEG,
        height: FIGURE_HEIGHT[model] * scale,
        uniformScale: scale,
        ...(character.hidden ? { visible: false } : {}),
        ...(character.locked ? { locked: true } : {}),
        posePreset: STAGE3D_POSE_PRESET[pose],
        ...(keys.length ? { keys } : {}),
        legacyPose: pose,
        figureModel: model,
      };
    }),
    cameras: scene.cameras.map((camera) => {
      const position: Stage3DVec3 = [camera.x, camera.y, camera.z];
      return {
        id: camera.id,
        label: camera.name,
        position,
        target: cameraTargetFromAngles(position, camera.yaw, camera.pitch),
        fov: camera.fov,
        aspectRatio: camera.aspect,
        ...(camera.lookAt ? { lookAt: camera.lookAt } : {}),
        keys: normalizeCameraKeys(camera.keys),
      };
    }),
    props: scene.props.map((prop) => ({
      id: prop.id,
      label: prop.name,
      kind: prop.shape,
      position: [prop.x, 0, prop.z],
      rotation: [0, prop.yaw * DEG, 0],
      size: [prop.w, prop.h, prop.d],
      color: DEFAULT_PROP_COLOR,
      ...(prop.hidden ? { visible: false } : {}),
      ...(prop.locked ? { locked: true } : {}),
    })),
    ...(scene.thumb ? { thumb: { ...scene.thumb } } : {}),
  };
  return state;
}

/**
 * 旧导演台场景迁移成当前 v2；保留时长、机位/人物/道具与关键帧，不修改传入场景。
 * 迁移前先校验旧形状（坏场景回退默认场景），迁移后再走统一规整，校验引用并剔除坏帧。
 */
export function migrateDirectorScene(scene: DirectorScene): Stage3DState {
  const legacy = normalizeScene(scene) ?? createDefaultScene();
  const state = buildStage3D(legacy);
  return normalizeStage3D(state) ?? buildStage3D(createDefaultScene());
}

/**
 * v1 / 参考格式 Stage3D 规整成当前 v2：兼容旧 yaw/pitch、道具 scale、assetPath 等字段。
 * 缺失 version 的参考输入只在显式迁移入口接受；读档遇到未知版本仍由 inspectStoredStage3D 保留原文。
 */
function normalizeLegacyStage3D(raw: unknown): Stage3DState | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.version !== undefined && raw.version !== 1) return undefined;
  if (!isFiniteNumber(raw.duration)) return undefined;
  if (!Array.isArray(raw.actors) || !Array.isArray(raw.cameras) || !Array.isArray(raw.props)) {
    return undefined;
  }
  const candidate: Record<string, unknown> = {
    ...raw,
    version: 2,
    actors: uniqueById(raw.actors, normalizeActor, DIRECTOR_LIMITS.characters),
    cameras: uniqueById(raw.cameras, normalizeCamera, DIRECTOR_LIMITS.cameras),
    props: uniqueById(raw.props, normalizeProp, DIRECTOR_LIMITS.props),
  };
  // 旧路径字段不允许进入 v2；只保留显式资产 ID
  delete candidate.glbRelativePath;
  delete candidate.backdropImagePath;
  delete candidate.backdropPath;
  delete candidate.glbPath;
  if (typeof raw.glbAssetId !== "string" || !isId(raw.glbAssetId)) {
    const fromGlb =
      assetIdFromLegacyPath(raw.glbRelativePath) ?? assetIdFromLegacyPath(raw.glbPath);
    if (fromGlb) candidate.glbAssetId = fromGlb;
    else delete candidate.glbAssetId;
  }
  if (typeof raw.backdropAssetId !== "string" || !isId(raw.backdropAssetId)) {
    const fromBackdrop =
      assetIdFromLegacyPath(raw.backdropImagePath) ?? assetIdFromLegacyPath(raw.backdropPath);
    if (fromBackdrop) candidate.backdropAssetId = fromBackdrop;
    else delete candidate.backdropAssetId;
  }
  return normalizeStage3D(candidate);
}

/**
 * 显式迁移入口：接受当前 v2、旧 v1 或参考格式（缺 version 的同类对象），
 * 返回规范化 v2；未知版本或坏结构返回 undefined，不修改输入。
 */
export function migrateStage3DInput(raw: unknown): Stage3DState | undefined {
  if (isRecord(raw) && raw.version === 2) return normalizeStage3D(raw);
  return normalizeLegacyStage3D(raw);
}

/** 节点里 data.stage3d 的读档判定：v2、待升级的 v1、未知/损坏原文与不存在 */
export type StoredStage3DInfo =
  | { kind: "none" }
  | { kind: "v2"; state: Stage3DState; raw: Stage3DState }
  | { kind: "v1"; state: Stage3DState; raw: Stage3DStoredState }
  | { kind: "unsupported"; raw: Stage3DStoredState };

/**
 * 检查存储的 stage3d：
 * - 合法 v2：规整后作为当前数据；
 * - 合法 v1：保留原始内容（不自动写入升级），同时给出内存中的 v2 视图；
 * - 未知版本/结构损坏：保留原始内容，只读，不转成默认场景。
 */
export function inspectStoredStage3D(raw: unknown): StoredStage3DInfo {
  if (raw === undefined) return { kind: "none" };
  if (isRecord(raw) && raw.version === 2) {
    const state = normalizeStage3D(raw);
    if (state) return { kind: "v2", state, raw: state };
  }
  if (isRecord(raw) && raw.version === 1) {
    const state = normalizeLegacyStage3D(raw);
    if (state) return { kind: "v1", state, raw: raw as Stage3DStoredState };
  }
  return { kind: "unsupported", raw: raw as Stage3DStoredState };
}

/**
 * 取可编辑的 Stage3D 视图：合法 v2 直接使用；v1 仅在内存迁移成 v2 视图；没有 stage3d 时从旧 scene 迁移。
 * 未知版本或损坏的 stage3d 返回 undefined（调用方必须保留原文并只读展示），不能用默认场景覆盖。
 */
export function ensureStage3D(data: {
  scene?: DirectorScene;
  stage3d?: unknown;
}): Stage3DState | undefined {
  const inspected = inspectStoredStage3D(data.stage3d);
  if (inspected.kind === "v2" || inspected.kind === "v1") return inspected.state;
  if (inspected.kind === "unsupported") return undefined;
  const scene = normalizeScene(data.scene) ?? createDefaultScene();
  return migrateDirectorScene(scene);
}

/** 当前类型守卫：是否为规范 v2 */
export function isStage3DState(value: unknown): value is Stage3DState {
  return isRecord(value) && value.version === 2 && !!normalizeStage3D(value);
}

export type { CameraKey, CharacterKey, Stage3DState };
