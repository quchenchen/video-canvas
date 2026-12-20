import type { CameraPose, DirectorScene, DirectorCameraAspect } from "@/types";

import { aspectRatioOf } from "./export";
import { loadFigureModels } from "./figure";
import { createShotRenderer } from "./render";
import { sampleCharacter } from "./sample";
import type { PoseLookup, StageVisuals } from "./stage";

/** 试拍/快照画面长边（像素） */
const CAPTURE_LONG_SIDE = 1280;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** 按画幅算试拍/快照尺寸（长边固定，短边取偶数） */
export function captureSize(aspect: DirectorCameraAspect): { width: number; height: number } {
  const ratio = aspectRatioOf(aspect);
  return ratio >= 1
    ? { width: CAPTURE_LONG_SIDE, height: even(CAPTURE_LONG_SIDE / ratio) }
    : { width: even(CAPTURE_LONG_SIDE * ratio), height: CAPTURE_LONG_SIDE };
}

/**
 * 拍当前机位一帧（临时试拍与持久快照共用）：与导出一致的画面、画幅与当前姿态。
 * 只生成图片 Blob，不写节点、不上传。
 */
export async function captureDirectorFrame(input: {
  scene: DirectorScene;
  cameraId: string;
  pose: CameraPose;
  aspect: DirectorCameraAspect;
  time: number;
  visuals?: StageVisuals;
  /** 人物姿态查询（可包含未记录的临时姿态）；缺省按 time 从已保存关键帧采样 */
  poseOf?: PoseLookup;
}): Promise<Blob | null> {
  const { scene, cameraId, pose, aspect, time, visuals } = input;
  const camera = scene.cameras.find((item) => item.id === cameraId);
  if (!camera) return null;
  await loadFigureModels(scene.characters.map((c) => c.model ?? "male"));
  const shot = createShotRenderer();
  try {
    const size = captureSize(camera.aspect ?? aspect);
    shot.setSize(size.width, size.height);
    const poseOf: PoseLookup =
      input.poseOf ??
      ((id) => {
        const character = scene.characters.find((c) => c.id === id);
        return character ? sampleCharacter(character, time) : undefined;
      });
    shot.renderPose(scene, poseOf, pose, visuals);
    // 背景纹理与 GLB 是异步加载的：等它们结束后重画一帧，保证与预览/导出画面一致
    await shot.ready();
    shot.renderPose(scene, poseOf, pose, visuals);
    return await shot.toBlob("image/jpeg", 0.9);
  } finally {
    shot.dispose();
  }
}
