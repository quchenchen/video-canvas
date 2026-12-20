import i18n from "i18next";
import type { CameraPose, DirectorAspect, DirectorCameraAspect, DirectorScene } from "@/types";

import type { StageVisuals } from "./stage";

import { DIRECTOR_FPS, frameCount } from "./scene";

/** 导出分辨率：长边 1280 或 1920 */
export type ExportResolution = "720p" | "1080p";

const LONG_SIDE: Record<ExportResolution, number> = { "720p": 1280, "1080p": 1920 };

/** 画幅的宽高比 */
export const ASPECT_RATIO: Record<DirectorAspect, number> = {
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "1:1": 1,
  "4:3": 4 / 3,
  "21:9": 21 / 9,
  "2.39:1": 2.39,
};

/** 任意画幅取值：预设名查表，自定义数值原样返回 */
export function aspectRatioOf(aspect: DirectorCameraAspect): number {
  return typeof aspect === "number" ? aspect : (ASPECT_RATIO[aspect] ?? 16 / 9);
}

/** 画幅展示文案：数值保留两位小数 */
export function aspectLabel(aspect: DirectorCameraAspect): string {
  return typeof aspect === "number" ? `${aspect.toFixed(2)}:1` : aspect;
}

const even = (n: number) => Math.round(n / 2) * 2;

/** 导出画面尺寸：长边固定，短边按画幅算并取偶数（H.264 要求） */
export function exportSize(
  aspect: DirectorCameraAspect,
  resolution: ExportResolution,
): { width: number; height: number } {
  const long = LONG_SIDE[resolution];
  const ratio = aspectRatioOf(aspect);
  return ratio >= 1
    ? { width: long, height: even(long / ratio) }
    : { width: even(long * ratio), height: long };
}

/** 导出文件名：导演台名_机位名.扩展名，文件名里的非法字符换成 - */
export const exportFileName = (nodeLabel: string, cameraName: string, ext: "mp4" | "png") =>
  `${nodeLabel}_${cameraName}`.replace(/[\\/:*?"<>|]/g, "-") + `.${ext}`;

/** 一个机位的渲染与编码会话：画面尺寸在 open 时就定下 */
export type CameraRender = {
  /** 把 t 秒的画面画到离屏画布上（不带网格、标签、控件）；frame 是整数帧索引 */
  renderFrame: (t: number, frame?: number) => Promise<void>;
  /** 把当前画面编码成一帧 */
  encodeFrame: (t: number, duration: number) => Promise<void>;
  /** 当前画面存成 PNG（首帧图） */
  snapshot: () => Promise<Blob>;
  /** 收尾，拿到 MP4 */
  finish: () => Promise<Blob>;
  /** 丢弃已编码的内容 */
  cancel: () => Promise<void>;
};

/** 导出引擎：真实实现是 three.js 离屏渲染 + Mediabunny 编码，测试里注入假的 */
export type DirectorExportOptions = {
  /** A→B 等自定义逐帧机位姿态；frame 是整数帧索引，返回 undefined 时按机位自身轨道采样 */
  cameraPoseAt?: (t: number, frame?: number) => CameraPose | undefined;
  visuals?: StageVisuals;
};

/** 导出模式：逐机位原轨道，或显式选择的一对 A→B 运镜 */
export type DirectorExportMode = "tracks" | "move";

/** 一次导出选择的校验输入 */
export type ExportSelectionInput = {
  /** 导出模式 */
  mode: DirectorExportMode;
  /** 对话框里勾选的机位 ID */
  selectedCameraIds: readonly string[];
  /** 当前场景里的全部机位 */
  cameras: readonly { id: string }[];
  /** A→B 起点机位配置 */
  startCameraId?: string;
  /** A→B 终点机位配置 */
  endCameraId?: string;
};

/** 导出选择校验结果：成功返回实际导出机位与是否套用 A→B 运镜 */
export type ExportSelectionResult =
  | {
      /** 选择有效 */
      ok: true;
      /** 实际要逐帧导出的机位 ID */
      cameraIds: string[];
      /** 是否套用 A→B 运镜采样 */
      useMove: boolean;
    }
  | {
      /** 选择无效 */
      ok: false;
      /** 给用户看的原因 */
      message: string;
    };

/**
 * 解析导出模式：原轨道模式按勾选机位各自导出，A→B 模式仅导出起点 A 一段并校验起止机位有效。
 * @param input 模式、勾选机位与 A→B 配置
 * @returns 实际导出机位列表与模式，或阻止原因
 */
export function resolveExportSelection(input: ExportSelectionInput): ExportSelectionResult {
  const existing = new Set(input.cameras.map((camera) => camera.id));
  const selected = input.selectedCameraIds.filter(
    (id, index, list) => existing.has(id) && list.indexOf(id) === index,
  );
  if (input.mode === "move") {
    const start =
      input.startCameraId && existing.has(input.startCameraId) ? input.startCameraId : undefined;
    const end =
      input.endCameraId && existing.has(input.endCameraId) ? input.endCameraId : undefined;
    if (!start) {
      return { ok: false, message: "A→B 运镜缺少有效的起点机位 A，请重新选择或切回原轨道导出" };
    }
    if (!end) {
      return { ok: false, message: "A→B 运镜缺少有效的终点机位 B，请重新选择或切回原轨道导出" };
    }
    if (start === end) {
      return { ok: false, message: "A→B 运镜的起点与终点不能是同一机位，请重新选择" };
    }
    return { ok: true, cameraIds: [start], useMove: true };
  }
  return { ok: true, cameraIds: selected, useMove: false };
}

export type DirectorExportEngine = {
  open: (
    scene: DirectorScene,
    cameraId: string,
    size: { width: number; height: number },
    options?: DirectorExportOptions,
  ) => Promise<CameraRender>;
};

export type CameraExportResult =
  | {
      cameraId: string;
      ok: true;
      video: Blob;
      firstFrame?: Blob;
      width: number;
      height: number;
    }
  | { cameraId: string; ok: false; error: string };

const abortError = () => new DOMException(i18n.t("director:export.canceled"), "AbortError");

/**
 * 逐个机位离线导出：按 1/24 秒步进渲染每一帧再编码，不依赖实时播放，时间精确。
 * 一个机位失败只记下原因、接着导下一个；取消时丢弃当前机位已编码的内容并抛 AbortError。
 */
export async function exportCameras(
  input: {
    scene: DirectorScene;
    cameraIds: string[];
    resolution: ExportResolution;
    withFirstFrame: boolean;
    signal?: AbortSignal;
    onProgress?: (cameraId: string, done: number, total: number) => void;
    cameraPoseAt?: (cameraId: string, t: number, frame?: number) => CameraPose | undefined;
    visuals?: StageVisuals;
  },
  engine: DirectorExportEngine,
): Promise<CameraExportResult[]> {
  const { scene, cameraIds, resolution, withFirstFrame, signal, onProgress } = input;
  const total = frameCount(scene.duration);
  const step = 1 / DIRECTOR_FPS;
  const results: CameraExportResult[] = [];

  for (const cameraId of cameraIds) {
    if (signal?.aborted) throw abortError();
    const camera = scene.cameras.find((c) => c.id === cameraId);
    if (!camera) {
      results.push({ cameraId, ok: false, error: i18n.t("director:export.cameraMissing") });
      continue;
    }
    const size = exportSize(camera.aspect, resolution);
    let render: CameraRender | undefined;
    try {
      render = await engine.open(scene, cameraId, size, {
        cameraPoseAt: (t, frame) => input.cameraPoseAt?.(cameraId, t, frame),
        visuals: input.visuals,
      });
      let firstFrame: Blob | undefined;
      for (let i = 0; i < total; i++) {
        if (signal?.aborted) throw abortError();
        const t = i / DIRECTOR_FPS;
        await render.renderFrame(t, i);
        if (i === 0 && withFirstFrame) firstFrame = await render.snapshot();
        await render.encodeFrame(t, step);
        onProgress?.(cameraId, i + 1, total);
      }
      if (signal?.aborted) throw abortError();
      const video = await render.finish();
      results.push({ cameraId, ok: true, video, firstFrame, ...size });
    } catch (error) {
      await render?.cancel().catch(() => {});
      if ((error as Error)?.name === "AbortError" || signal?.aborted) throw abortError();
      results.push({
        cameraId,
        ok: false,
        error: error instanceof Error ? error.message : i18n.t("director:export.failed"),
      });
    }
  }
  return results;
}
