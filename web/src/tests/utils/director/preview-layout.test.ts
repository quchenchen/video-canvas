import { describe, expect, test } from "bun:test";

import { floatingPreviewLayout } from "@/utils/director/preview-layout";

describe("导演台取景浮窗跟随实际视口", () => {
  test("小镜或侧栏占用空间后，优先给中央对象和视角按钮留位置", () => {
    for (const area of [
      { width: 270, height: 220 },
      { width: 520, height: 400 },
      { width: 880, height: 240 },
    ]) {
      const frame = floatingPreviewLayout(area, 16 / 9, false);
      expect(frame.compact).toBe(true);
      expect(frame.panelWidth + 24).toBeLessThanOrEqual(area.width);
      expect(frame.bottom).toBeGreaterThanOrEqual(56);
    }
  });

  test("宽屏展开时留出视口中央，画幅准确，试拍缩略图和工具行不挤出短屏", () => {
    for (const area of [
      { width: 270, height: 220 },
      { width: 600, height: 320 },
      { width: 920, height: 600 },
    ]) {
      for (const ratio of [16 / 9, 9 / 16, 2.39, 1]) {
        for (const captured of [false, true]) {
          const layout = floatingPreviewLayout(area, ratio, captured);
          const { width, height } = layout.frame;
          expect(width).toBeGreaterThan(0);
          expect(height).toBeGreaterThan(0);
          expect(width).toBeLessThanOrEqual(layout.panelWidth);
          expect(Math.abs(width / height - ratio)).toBeLessThan(0.04);
          expect(height + 40 + 24 + (captured ? 56 : 0) + layout.bottom + 12).toBeLessThanOrEqual(
            area.height,
          );
          if (area.width >= 600) {
            expect(layout.compact).toBe(false);
            expect(layout.panelWidth + 12).toBeLessThan(area.width / 2);
          }
        }
      }
    }
    expect(floatingPreviewLayout({ width: 900, height: 600 }, 16 / 9, false).frame).toEqual({
      width: 296,
      height: 167,
    });
  });
});
