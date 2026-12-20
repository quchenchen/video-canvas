// 3D 导演台运镜采样：A→B 起止机位与人物轨道统一逐帧采样，供预览、试拍/快照与离线导出共用。
// 纯数据计算，不修改传入场景，不依赖 Three.js。

import type {
  CameraKey,
  CharacterKey,
  KeyEase,
  Stage3DActor,
  Stage3DCamera,
  Stage3DCameraMoveEasing,
  Stage3DState,
  Stage3DVec3,
} from "@/types";

import {
  aspectRatioValue,
  cameraTargetFromAngles,
  DEFAULT_CAMERA_TARGET_DISTANCE,
} from "./camera-math";

/** 与导演台离线导出/旧轨道一致的帧率 */
export const STAGE3D_FPS = 24;

/** 相机在某时刻/帧的世界空间姿态（目标点世界坐标 + 垂直 FOV） */
export interface CameraPose3D {
  position: Stage3DVec3;
  target: Stage3DVec3;
  fov: number;
}

/** 人物在某时刻的站位与朝向（弧度） */
export interface ActorPose3D {
  position: Stage3DVec3;
  rotationY: number;
}

/** A→B 运镜的一帧输出 */
export interface CameraMoveFrame {
  /** 帧号 i ∈ [0, N-1] */
  index: number;
  /** 编码时间戳 t_i = i / 24 */
  time: number;
  /** 缓动前进度 u_i = i / (N - 1) */
  progress: number;
  /** 缓动后进度 v_i = ease(u_i) */
  easedProgress: number;
  /** 相机姿态：首帧 A、末帧精确为 B */
  camera: CameraPose3D;
  /** 输出画幅宽高比：默认取 A 机位画幅，不应用 B 的画幅 */
  aspectRatio: number;
  /** 每个演员在该帧时间点的站位/朝向；继续遵循各自轨道 */
  actors: Record<string, ActorPose3D>;
}

export type CameraMoveError = "invalid-duration" | "missing-start" | "missing-end";

export interface CameraMovePlan {
  startCameraId: string;
  endCameraId: string;
  easing: Stage3DCameraMoveEasing;
  /** 输出时长（秒），沿用场景 duration，只读 */
  duration: number;
  /** 总帧数 N = round(duration × 24) */
  frameCount: number;
  /** 输出画幅宽高比（A 机位） */
  aspectRatio: number;
  /** 取指定帧；越界夹到 [0, N-1] */
  frameAt: (index: number) => CameraMoveFrame;
  /** 播放头时间映射到帧：floor(t × 24)，夹到 [0, N-1] */
  frameAtTime: (time: number) => CameraMoveFrame;
}

export type CameraMoveResolution =
  | { ok: true; plan: CameraMovePlan }
  | { ok: false; error: CameraMoveError };

const lerp = (from: number, to: number, u: number) => from + (to - from) * u;

const lerpVec3 = (from: Stage3DVec3, to: Stage3DVec3, u: number): Stage3DVec3 => [
  lerp(from[0], to[0], u),
  lerp(from[1], to[1], u),
  lerp(from[2], to[2], u),
];

const smoothstep = (u: number) => u * u * (3 - 2 * u);

/** A→B 运镜进度曲线：默认 smoothstep（easeInOut），可选线性 */
export function easeCameraMove(easing: Stage3DCameraMoveEasing, progress: number): number {
  const u = Math.min(1, Math.max(0, progress));
  return easing === "linear" ? u : smoothstep(u);
}

function eased(ease: KeyEase, u: number): number {
  return ease === "linear" ? u : smoothstep(u);
}

type NumberKey = { t: number; ease: KeyEase } & Record<string, number>;

/**
 * 与旧导演台 sampleKeys 同语义：按时间升序关键帧线性/缓动插值；
 * 无关键帧时用静态值，首帧前取首帧、末帧后取末帧；角度按最短方向。
 */
function sampleNumberKeys<P extends Record<string, number>>(
  keys: NumberKey[],
  t: number,
  fields: readonly (keyof P & string)[],
  fallback: P,
  angles: readonly string[],
): P {
  const pick = (source: Record<string, number>) =>
    Object.fromEntries(fields.map((field) => [field, source[field]])) as P;
  if (keys.length === 0) return pick(fallback);
  if (t <= keys[0].t) return pick(keys[0]);
  const lastKey = keys[keys.length - 1];
  if (t >= lastKey.t) return pick(lastKey);
  let index = 0;
  while (keys[index + 1].t < t) index++;
  const from = keys[index];
  const to = keys[index + 1];
  const u = eased(from.ease, (t - from.t) / (to.t - from.t));
  const result = {} as Record<string, number>;
  for (const field of fields) {
    const a = from[field];
    const b = to[field];
    if (angles.includes(field)) {
      const delta = ((((b - a) % 360) + 540) % 360) - 180;
      result[field] = a + delta * u;
    } else {
      result[field] = lerp(a, b, u);
    }
  }
  return result as P;
}

const ACTOR_FIELDS = ["x", "z", "yaw"] as const;
const CAMERA_FIELDS = ["x", "y", "z", "yaw", "pitch", "fov"] as const;

/** 人物在 t 秒时的站位与朝向（保留 actor keys 的 x/z/yaw 度语义，输出弧度） */
export function sampleStage3DActor(actor: Stage3DActor, t: number): ActorPose3D {
  const keys = (actor.keys ?? []) as unknown as NumberKey[];
  if (keys.length === 0) {
    return { position: [...actor.position], rotationY: actor.rotationY };
  }
  const base = {
    x: actor.position[0],
    z: actor.position[2],
    yaw: (actor.rotationY * 180) / Math.PI,
  };
  const pose = sampleNumberKeys<{ x: number; z: number; yaw: number }>(
    keys,
    t,
    ACTOR_FIELDS,
    base,
    ["yaw"],
  );
  return {
    position: [pose.x, actor.position[1], pose.z],
    rotationY: (pose.yaw * Math.PI) / 180,
  };
}

function cameraTargetDistance(camera: Stage3DCamera): number {
  const dx = camera.target[0] - camera.position[0];
  const dy = camera.target[1] - camera.position[1];
  const dz = camera.target[2] - camera.position[2];
  const distance = Math.hypot(dx, dy, dz);
  return distance > 0.001 ? distance : DEFAULT_CAMERA_TARGET_DISTANCE;
}

/** 机位在 t 秒的姿态：优先按已有轨道采样（保留旧 yaw/pitch 时间语义），否则用静态 target */
export function sampleStage3DCamera(camera: Stage3DCamera, t: number): CameraPose3D {
  const keys = (camera.keys ?? []) as unknown as NumberKey[];
  if (keys.length === 0) {
    return { position: [...camera.position], target: [...camera.target], fov: camera.fov };
  }
  const base = {
    x: camera.position[0],
    y: camera.position[1],
    z: camera.position[2],
    yaw: 0,
    pitch: 0,
    fov: camera.fov,
  };
  const pose = sampleNumberKeys<{
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    fov: number;
  }>(keys, t, CAMERA_FIELDS, base, ["yaw", "pitch"]);
  const position: Stage3DVec3 = [pose.x, pose.y, pose.z];
  return {
    position,
    target: cameraTargetFromAngles(position, pose.yaw, pose.pitch, cameraTargetDistance(camera)),
    fov: Math.min(120, Math.max(10, pose.fov)),
  };
}

/** 解析一组 A→B 运镜；机位缺失/时长非法时返回明确错误，不静默替换 */
export function resolveCameraMove(state: Stage3DState): CameraMoveResolution {
  if (!Number.isFinite(state.duration) || state.duration <= 0) {
    return { ok: false, error: "invalid-duration" };
  }
  const start = state.startCameraId
    ? state.cameras.find((c) => c.id === state.startCameraId)
    : undefined;
  if (!start) return { ok: false, error: "missing-start" };
  const end = state.endCameraId ? state.cameras.find((c) => c.id === state.endCameraId) : undefined;
  if (!end) return { ok: false, error: "missing-end" };

  const easing: Stage3DCameraMoveEasing = state.cameraMoveEasing ?? "easeInOut";
  const duration = state.duration;
  const frameCount = Math.max(1, Math.round(duration * STAGE3D_FPS));
  const aspectRatio = aspectRatioValue(start.aspectRatio);
  const startPose = sampleStage3DCamera(start, 0);
  const endPose = sampleStage3DCamera(end, duration);
  const actors = state.actors;

  const frameAt = (rawIndex: number): CameraMoveFrame => {
    const index = Math.min(frameCount - 1, Math.max(0, Math.round(rawIndex)));
    const time = index / STAGE3D_FPS;
    const progress = frameCount === 1 ? 1 : index / (frameCount - 1);
    const easedProgress = easeCameraMove(easing, progress);
    const camera: CameraPose3D = {
      position: lerpVec3(startPose.position, endPose.position, easedProgress),
      target: lerpVec3(startPose.target, endPose.target, easedProgress),
      fov: lerp(startPose.fov, endPose.fov, easedProgress),
    };
    const actorPoses: Record<string, ActorPose3D> = {};
    for (const actor of actors) actorPoses[actor.id] = sampleStage3DActor(actor, time);
    return { index, time, progress, easedProgress, camera, aspectRatio, actors: actorPoses };
  };

  const frameAtTime = (time: number): CameraMoveFrame => {
    const safe = Number.isFinite(time) ? time : 0;
    const index = Math.min(frameCount - 1, Math.max(0, Math.floor(safe * STAGE3D_FPS)));
    return frameAt(index);
  };

  return {
    ok: true,
    plan: {
      startCameraId: start.id,
      endCameraId: end.id,
      easing,
      duration,
      frameCount,
      aspectRatio,
      frameAt,
      frameAtTime,
    },
  };
}

export type { CameraKey, CharacterKey };
