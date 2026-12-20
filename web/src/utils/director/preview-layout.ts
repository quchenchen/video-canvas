import { fitFrame, FLOATING_FRAME, type Frame } from "./layout";

/**
 * 按导演视口的可用空间摆放取景窗。聊天面板、资产栏和时间轴都会独立改变这块区域。
 * 视口较小时默认收起，主动展开后为下面的视角按钮留出一行。
 */
export function floatingPreviewLayout(area: Frame, ratio: number, captured: boolean) {
  const compact = area.width < 600 || area.height < 300;
  const bottom = compact ? 56 : 12;
  const panelWidth = Math.max(
    0,
    Math.min(FLOATING_FRAME.width, compact ? area.width - 24 : Math.floor(area.width * 0.4)),
  );
  // 与取景窗内的工具行、参数行、临时试拍行高度对应。
  const controls = 40 + 24 + (captured ? 56 : 0);
  const frame = fitFrame(
    panelWidth,
    Math.min(FLOATING_FRAME.maxHeight, area.height - bottom - 12 - controls),
    ratio,
  );
  return { compact, panelWidth, bottom, frame };
}
