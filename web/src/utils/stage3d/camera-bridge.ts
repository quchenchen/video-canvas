// A→B 运镜与旧编辑器 CameraPose 的桥接：预览、临时试拍与导出共用同一帧输出。
import type { CameraPose, Stage3DState } from "@/types";

import {
  resolveCameraMove,
  type CameraMoveFrame,
  type CameraMovePlan,
  type CameraPose3D,
} from "./camera-sampling";
import { cameraAnglesFromTarget } from "./editor-scene";

/** 3D 相机姿态（位置 + 目标点 + FOV）→ 旧编辑器/渲染层使用的 yaw/pitch 姿态 */
export function cameraPoseFrom3D(pose: CameraPose3D): CameraPose {
  const angles = cameraAnglesFromTarget(pose.position, pose.target);
  return {
    x: pose.position[0],
    y: pose.position[1],
    z: pose.position[2],
    yaw: angles.yaw,
    pitch: angles.pitch,
    fov: pose.fov,
  };
}

/** 同一份 Stage3D 状态对象缓存解析好的运镜计划，场景未变时预览每帧不重复解析 */
const planCache = new WeakMap<Stage3DState, Map<string, CameraMovePlan | null>>();

/**
 * 当前机位是否需要套用 A→B 运镜：仅配置了不同的起止机位且机位是起点 A。
 * 先做这个轻量判断，再决定要不要构建完整 Stage3D 或解析运镜计划。
 * @param state 含起止机位配置的状态（Stage3D 或编辑器 extras）
 * @param cameraId 机位 id
 * @returns 是否应使用 A→B 采样
 */
export function hasCameraMove(
  state: { startCameraId?: string; endCameraId?: string } | null | undefined,
  cameraId: string,
): boolean {
  return (
    !!state?.startCameraId &&
    !!state?.endCameraId &&
    state.startCameraId === cameraId &&
    state.endCameraId !== cameraId
  );
}

/**
 * 取机位的 A→B 运镜计划；按状态对象缓存，非起点或配置不完整返回 undefined。
 * @param state 完整 Stage3D 状态
 * @param cameraId 机位 id
 * @returns 运镜计划或 undefined
 */
export function cameraMovePlan(
  state: Stage3DState | null | undefined,
  cameraId: string,
): CameraMovePlan | undefined {
  if (!state || !hasCameraMove(state, cameraId)) return undefined;
  let cached = planCache.get(state);
  if (!cached) {
    cached = new Map();
    planCache.set(state, cached);
  }
  if (cached.has(cameraId)) return cached.get(cameraId) ?? undefined;
  const resolved = resolveCameraMove(state);
  const plan = resolved.ok ? resolved.plan : null;
  cached.set(cameraId, plan);
  return plan ?? undefined;
}

/** 按播放头时间取 A→B 运镜的完整帧（相机与人物同一帧时间，含帧时间与进度） */
export function cameraMoveFrameAt(
  state: Stage3DState | null | undefined,
  cameraId: string,
  t: number,
): CameraMoveFrame | undefined {
  return cameraMovePlan(state, cameraId)?.frameAtTime(t);
}

/** 按整数帧索引取 A→B 运镜的完整帧（导出用，避免浮点误差扣帧） */
export function cameraMoveFrameAtFrame(
  state: Stage3DState | null | undefined,
  cameraId: string,
  frameIndex: number,
): CameraMoveFrame | undefined {
  return cameraMovePlan(state, cameraId)?.frameAt(frameIndex);
}

/** 给定完整的 Stage3D 状态与机位，在 t 秒按播放头取 A→B 运镜姿态；不匹配或未配置返回 undefined */
export function cameraMovePoseAt(
  state: Stage3DState | null | undefined,
  cameraId: string,
  t: number,
): CameraPose | undefined {
  const frame = cameraMoveFrameAt(state, cameraId, t);
  return frame ? cameraPoseFrom3D(frame.camera) : undefined;
}

/** 导出按整数帧索引取 A→B 运镜姿态，避免 t=i/24 的浮点误差把帧号扣掉一帧 */
export function cameraMovePoseAtFrame(
  state: Stage3DState | null | undefined,
  cameraId: string,
  frameIndex: number,
): CameraPose | undefined {
  const frame = cameraMoveFrameAtFrame(state, cameraId, frameIndex);
  return frame ? cameraPoseFrom3D(frame.camera) : undefined;
}
