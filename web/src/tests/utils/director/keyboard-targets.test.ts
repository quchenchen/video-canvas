import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PerspectiveCamera } from "three";

import { attachFreeCamera, type LookPose } from "@/components/director/free-camera";
import { isDirectorTypingTarget } from "@/components/director/keyboard-targets";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

let dom: DomEnv;

beforeEach(async () => {
  dom = await installDom();
});

afterEach(() => {
  dom.restore();
});

describe("导演台键盘目标排除", () => {
  test("轴标签页、浮层、抽屉和菜单里的方向键不会移动自由相机", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const camera = new PerspectiveCamera();
    const pose: LookPose = { x: 0, y: 2, z: 5, yaw: 0, pitch: 0, fov: 50 };
    const writes: Partial<LookPose>[] = [];
    const controller = attachFreeCamera({
      element,
      camera,
      allowPan: true,
      gizmoBusy: { current: false },
      driver: {
        read: () => pose,
        write: (patch) => writes.push(patch),
        begin: () => {},
        end: () => {},
      },
    });
    const excluded: Array<[keyof HTMLElementTagNameMap, string, string]> = [
      ["button", "role", "tab"],
      ["div", "data-director-overlay", ""],
      ["div", "data-slot", "sheet-content"],
      ["div", "data-director-menu", ""],
    ];
    try {
      for (const [tag, attr, value] of excluded) {
        const target = document.createElement(tag);
        target.setAttribute(attr, value);
        document.body.appendChild(target);
        expect(isDirectorTypingTarget(target)).toBe(true);
        target.dispatchEvent(new dom.win.KeyboardEvent("keydown", { code: "KeyW", bubbles: true }));
        controller.tick(0.1);
        expect(writes).toEqual([]);
        target.dispatchEvent(new dom.win.KeyboardEvent("keyup", { code: "KeyW", bubbles: true }));
      }

      const normal = document.createElement("div");
      document.body.appendChild(normal);
      expect(isDirectorTypingTarget(normal)).toBe(false);
      normal.dispatchEvent(new dom.win.KeyboardEvent("keydown", { code: "KeyW", bubbles: true }));
      controller.tick(0.1);
      expect(writes.length).toBe(1);
      expect(writes[0].z).toBeLessThan(pose.z);
      normal.dispatchEvent(new dom.win.KeyboardEvent("keyup", { code: "KeyW", bubbles: true }));
      controller.tick(0.1);
      expect(writes.length).toBe(1);
    } finally {
      controller.dispose();
    }
  });
});
