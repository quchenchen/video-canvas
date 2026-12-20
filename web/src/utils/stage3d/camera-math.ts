import type { DirectorAspect, Stage3DCameraAspect, Stage3DVec3 } from "@/types";

/** 角度转弧度 */
export const DEG = Math.PI / 180;

const ASPECT_VALUES: Record<DirectorAspect, number> = {
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "1:1": 1,
  "4:3": 4 / 3,
  "21:9": 21 / 9,
  "2.39:1": 2.39,
};

/** 画幅换算成宽高比数值；自定义数字原样返回 */
export function aspectRatioValue(aspect: Stage3DCameraAspect): number {
  return typeof aspect === "number" ? aspect : ASPECT_VALUES[aspect];
}

/** 旧导演台只有 yaw/pitch 时，把视线方向换算成默认目标点所用的距离（米） */
export const DEFAULT_CAMERA_TARGET_DISTANCE = 4;

/**
 * 由机位位置与 yaw/pitch（度）计算视线方向上的目标点。
 * 与旧导演台 forwardOf 的约定一致：yaw=0 朝 -z，pitch 抬头为正。
 */
export function cameraTargetFromAngles(
  position: Stage3DVec3,
  yaw: number,
  pitch: number,
  distance = DEFAULT_CAMERA_TARGET_DISTANCE,
): Stage3DVec3 {
  const yawRad = yaw * DEG;
  const pitchRad = pitch * DEG;
  const cosPitch = Math.cos(pitchRad);
  return [
    position[0] + Math.sin(yawRad) * cosPitch * distance,
    position[1] + Math.sin(pitchRad) * distance,
    position[2] - Math.cos(yawRad) * cosPitch * distance,
  ];
}
