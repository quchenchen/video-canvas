import type { FigureModel } from "@/types";

/** 人物站直时的身高（米） */
export const FIGURE_HEIGHT: Record<FigureModel, number> = { male: 1.78, female: 1.68 };

/** 人物头顶往上的高度（米，未缩放）：名字标签摆在这上面，留出举手的余地 */
export const FIGURE_TOP = 1.95;

/** 所有人台模型 */
export const FIGURE_MODELS: readonly FigureModel[] = ["male", "female"];

/** 旧导演台的体型缩放范围（0.8–1.2） */
export const FIGURE_SCALE_RANGE = { min: 0.8, max: 1.2 } as const;

/** 把体型缩放夹在旧导演台允许的范围内；非有限数字按 1 处理 */
export function clampFigureScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(FIGURE_SCALE_RANGE.max, Math.max(FIGURE_SCALE_RANGE.min, value));
}
