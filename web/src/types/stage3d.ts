/**
 * 3D 导演台（Stage3D）场景数据，统一新导演台字段命名与版本化结构。
 *
 * 存在导演台节点的 data.stage3d 里，随画布自动保存；旧的 data.scene 在迁移期作为兼容读取与恢复副本保留。
 * 坐标单位是米；人物 rotationY 与道具 rotation 用弧度；旧关键帧 yaw/pitch 与焦距角度仍沿用旧导演台的度数约定。
 */

import type {
  CameraKey,
  CharacterKey,
  DirectorAspect,
  FigureModel,
  PoseId,
  PropShape,
} from "./director";

export type Stage3DVec3 = [number, number, number];

/** 人物姿势预设：保留旧导演台全部 12 种姿势，不把倒地等姿势折叠成通用 action */
export type Stage3DPosePreset =
  | "idle"
  | "walk"
  | "run"
  | "sit"
  | "dialogue"
  | "action"
  | "crouch"
  | "point"
  | "stand"
  | "talk"
  | "armsCrossed"
  | "wave"
  | "raiseHand"
  | "lookBack"
  | "lying";

/** 逐关节微调 */
export interface Stage3DPoseJoints {
  headYaw?: number;
  headPitch?: number;
  torsoLean?: number;
  leftArmRaise?: number;
  rightArmRaise?: number;
  leftElbow?: number;
  rightElbow?: number;
  leftLegSwing?: number;
  rightLegSwing?: number;
}

/** 场景里的人物（灰模） */
export interface Stage3DActor {
  id: string;
  label: string;
  color: string;
  position: Stage3DVec3;
  /** 偏航角（弧度），与旧导演台 rotationY 同义 */
  rotationY: number;
  rotation?: Stage3DVec3;
  scale?: Stage3DVec3;
  /** 灰模最终身高（米），已包含体型缩放；渲染时不得再乘一次 uniformScale */
  height: number;
  /** 旧导演台体型缩放（0.8–1.2），仅用于兼容旧编辑器，不重复作用于 height */
  uniformScale?: number;
  visible?: boolean;
  locked?: boolean;
  posePreset: Stage3DPosePreset;
  poseJoints?: Stage3DPoseJoints;
  /** 旧导演台人物关键帧（角度为度）；空数组或省略时用静态站位 */
  keys?: CharacterKey[];
  /** 从旧导演台迁移时保留的精确姿势，避免倒地等姿势被通用动作覆盖 */
  legacyPose?: PoseId;
  figureModel?: FigureModel;
}

/** 道具种类：兼容旧导演台 PropShape，并加入白模与外部 GLB */
export type Stage3DPropKind = PropShape | "floor" | "desk" | "pillar" | "arch" | "glb";

/** 场景里的道具 */
export interface Stage3DProp {
  id: string;
  label: string;
  kind: Stage3DPropKind;
  /** 上传后的 3D 资产 ID；不保存相对路径或外部 URL */
  glbAssetId?: string;
  position: Stage3DVec3;
  /** 欧拉旋转（弧度） */
  rotation: Stage3DVec3;
  /** 宽、高、深（米），对应旧导演台道具尺寸 */
  size: Stage3DVec3;
  scale?: Stage3DVec3;
  color: string;
  visible?: boolean;
  locked?: boolean;
}

/** 机位画幅：沿用旧预设名，也允许自定义正比例（如 2.39） */
export type Stage3DCameraAspect = DirectorAspect | number;

/** 场景里的机位 */
export interface Stage3DCamera {
  id: string;
  label: string;
  position: Stage3DVec3;
  /** 观察目标点（世界坐标，米）；旧 yaw/pitch 迁移时按视线方向换算出默认目标点 */
  target: Stage3DVec3;
  /** 垂直视场角（度，10–120） */
  fov: number;
  aspectRatio: Stage3DCameraAspect;
  /** 看向的人物 id */
  lookAt?: string;
  /** 旧轨道关键帧（t 升序）；为空时用静态状态 */
  keys?: CameraKey[];
  focalLengthMm?: number;
  shotPreset?: string;
  linkedNodeId?: string;
  /** 最近抓取的图片资产 id（不保存路径/URL） */
  lastCaptureAssetId?: string;
}

/** 截图 / 快照（只引用资产 id） */
export interface Stage3DSnapshot {
  id: string;
  cameraId: string;
  label: string;
  assetId: string;
  createdAt: string;
}

/** A→B 起止机位运镜缓动 */
export type Stage3DCameraMoveEasing = "easeInOut" | "linear";

/** 3D 导演台场景状态（当前规范 v2） */
export interface Stage3DState {
  version: 2;
  /** 镜头时长（秒），1–15，0.5 步进 */
  duration: number;
  activeCameraId: string;
  actors: Stage3DActor[];
  cameras: Stage3DCamera[];
  props: Stage3DProp[];
  presetId?: string;
  lightingPreset?: "studio" | "cyber" | "golden";
  showGrid?: boolean;
  startCameraId?: string;
  endCameraId?: string;
  cameraMoveEasing?: Stage3DCameraMoveEasing;
  scenePrompt?: string;
  glbAssetId?: string;
  backdropAssetId?: string;
  keyLightAngle?: number;
  ambientIntensity?: number;
  snapshots?: Stage3DSnapshot[];
  /** 节点上的缩略图，沿用旧导演台字段 */
  thumb?: { assetId: string; url: string };
}

/**
 * 节点 data.stage3d 的存储形态：合法 v2、尚未升级的 v1/参考原文，或未知/损坏原文。
 * 读取未知版本时必须原样保留，不能在保存相邻节点或整图时丢失或降级。
 */
export type Stage3DStoredState =
  | Stage3DState
  | (Record<string, unknown> & { version?: unknown })
  | readonly unknown[]
  | string
  | number
  | boolean
  | null;
