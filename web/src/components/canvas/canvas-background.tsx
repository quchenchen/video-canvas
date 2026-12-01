import { Background, useStore } from "@xyflow/react";

import {
  BACKGROUND_DOT_MIN_GAP,
  BACKGROUND_DOT_SIZE,
  BACKGROUND_VARIANTS,
} from "@/constants/canvas";
import { GRID_SIZE, type CanvasBackground } from "@/store";

/**
 * 点阵圆点的屏幕直径固定。缩小时按倍数拉大网格间距，保留原网格上的一部分圆点。
 * 偏移抵消 xyflow 按半格居中的变化，让保留下来的点留在原位。
 */
export function CanvasBackgroundLayer({ background }: { background: CanvasBackground }) {
  const dots = background === "dots";
  const zoom = useStore((state) => (dots ? state.transform[2] : 1));
  if (background === "none") return null;
  const minGapMultiplier = Math.max(1, BACKGROUND_DOT_MIN_GAP / (GRID_SIZE * zoom));
  const gap = GRID_SIZE * 2 ** Math.ceil(Math.log2(minGapMultiplier));
  return (
    <Background
      variant={BACKGROUND_VARIANTS[background]}
      gap={gap}
      offset={(GRID_SIZE - gap) / 2}
      size={dots ? BACKGROUND_DOT_SIZE / zoom : undefined}
    />
  );
}
