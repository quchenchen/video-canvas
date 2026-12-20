import { describe, expect, test } from "bun:test";

import type { CameraKey, Stage3DState } from "@/types";
import {
  easeCameraMove,
  resolveCameraMove,
  sampleStage3DActor,
  sampleStage3DCamera,
  STAGE3D_FPS,
} from "@/utils/stage3d/camera-sampling";

function baseState(overrides: Partial<Stage3DState> = {}): Stage3DState {
  return {
    version: 2,
    duration: 3,
    activeCameraId: "cam-a",
    startCameraId: "cam-a",
    endCameraId: "cam-b",
    cameraMoveEasing: "easeInOut",
    actors: [],
    props: [],
    cameras: [
      {
        id: "cam-a",
        label: "A",
        position: [0, 1, 4],
        target: [0, 1, 0],
        fov: 50,
        aspectRatio: "16:9",
        keys: [],
      },
      {
        id: "cam-b",
        label: "B",
        position: [4, 2, 4],
        target: [4, 1, 0],
        fov: 30,
        aspectRatio: "9:16",
        keys: [],
      },
    ],
    ...overrides,
  };
}

function resolve(state: Stage3DState) {
  const result = resolveCameraMove(state);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.plan;
}

describe("A→B 运镜逐帧采样", () => {
  test("3 秒 24fps 共 72 帧：首帧 A、末帧精确到 B，画幅锁定 A", () => {
    const plan = resolve(baseState());
    expect(plan.frameCount).toBe(72);
    expect(plan.duration).toBe(3);
    expect(plan.easing).toBe("easeInOut");
    expect(plan.aspectRatio).toBeCloseTo(16 / 9, 8);

    const first = plan.frameAt(0);
    expect(first.index).toBe(0);
    expect(first.time).toBe(0);
    expect(first.progress).toBe(0);
    expect(first.easedProgress).toBe(0);
    expect(first.camera).toEqual({ position: [0, 1, 4], target: [0, 1, 0], fov: 50 });
    expect(first.aspectRatio).toBeCloseTo(16 / 9, 8);

    const last = plan.frameAt(71);
    expect(last.index).toBe(71);
    expect(last.time).toBe(71 / 24);
    expect(last.progress).toBe(1);
    expect(last.easedProgress).toBe(1);
    expect(last.camera).toEqual({ position: [4, 2, 4], target: [4, 1, 0], fov: 30 });
    // B 是竖屏，但输出仍按 A 的 16:9，不随 B 画幅切换
    expect(last.aspectRatio).toBeCloseTo(16 / 9, 8);

    const one = plan.frameAt(1);
    const u = 1 / 71;
    const eased = u * u * (3 - 2 * u);
    expect(one.progress).toBeCloseTo(u, 12);
    expect(one.easedProgress).toBeCloseTo(eased, 12);
    expect(one.camera.position[0]).toBeCloseTo(4 * eased, 10);
    expect(one.camera.position[1]).toBeCloseTo(1 + eased, 10);
    expect(one.camera.target[0]).toBeCloseTo(4 * eased, 10);
    expect(one.camera.fov).toBeCloseTo(50 - 20 * eased, 10);
  });

  test("线性缓动与播放头映射：floor(t×24) 并夹在 [0, N-1]；末帧不会提前停止", () => {
    const plan = resolve(baseState({ cameraMoveEasing: "linear" }));
    const mid = plan.frameAt(35);
    expect(mid.progress).toBeCloseTo(35 / 71, 12);
    expect(mid.easedProgress).toBeCloseTo(35 / 71, 12);
    expect(mid.camera.position[0]).toBeCloseTo((4 * 35) / 71, 10);
    expect(mid.camera.fov).toBeCloseTo(50 - (20 * 35) / 71, 10);

    expect(plan.frameAtTime(0).index).toBe(0);
    expect(plan.frameAtTime(1.5).index).toBe(36);
    expect(plan.frameAtTime(2.999).index).toBe(71);
    expect(plan.frameAtTime(3).index).toBe(71);
    expect(plan.frameAtTime(99).index).toBe(71);
    expect(plan.frameAtTime(-5).index).toBe(0);
    expect(plan.frameAt(999).index).toBe(71);
    expect(plan.frameAt(-3).index).toBe(0);
    expect(plan.frameAtTime(3).camera).toEqual({
      position: [4, 2, 4],
      target: [4, 1, 0],
      fov: 30,
    });
  });

  test("缓动曲线与旧轨道保持 smoothstep / linear 语义", () => {
    const u = 0.25;
    expect(easeCameraMove("linear", u)).toBe(u);
    expect(easeCameraMove("easeInOut", u)).toBeCloseTo(u * u * (3 - 2 * u), 12);
    expect(easeCameraMove("easeInOut", -1)).toBe(0);
    expect(easeCameraMove("easeInOut", 2)).toBe(1);
  });

  test("A 取起始姿态、B 取结束姿态；原有轨道时间语义保留", () => {
    const state = baseState({
      duration: 5,
      cameras: [
        {
          id: "cam-a",
          label: "A",
          position: [0, 1, 4],
          target: [0, 1, 0],
          fov: 50,
          aspectRatio: "16:9",
          keys: [
            { t: 0, x: 0, y: 1, z: 4, yaw: 0, pitch: 0, fov: 50, ease: "linear" },
            { t: 2, x: 99, y: 1, z: 4, yaw: 80, pitch: 0, fov: 40, ease: "linear" },
          ],
        },
        {
          id: "cam-b",
          label: "B",
          position: [2, 1, 4],
          target: [2, 1, 0],
          fov: 60,
          aspectRatio: "9:16",
          keys: [
            { t: 1, x: 1, y: 1, z: 4, yaw: 0, pitch: 0, fov: 60, ease: "linear" },
            { t: 4, x: 4, y: 1, z: 4, yaw: 0, pitch: 0, fov: 70, ease: "linear" },
          ],
        },
      ],
    });
    const plan = resolve(state);
    expect(plan.frameCount).toBe(120);
    const first = plan.frameAt(0);
    expect(first.camera.position).toEqual([0, 1, 4]);
    expect(first.camera.fov).toBe(50);
    expect(first.camera.target[0]).toBeCloseTo(0, 8);
    expect(first.camera.target[1]).toBeCloseTo(1, 8);
    expect(first.camera.target[2]).toBeCloseTo(0, 8);

    const last = plan.frameAt(119);
    expect(last.time).toBe(119 / 24);
    expect(last.camera.position).toEqual([4, 1, 4]);
    expect(last.camera.target[0]).toBeCloseTo(4, 8);
    expect(last.camera.target[1]).toBeCloseTo(1, 8);
    expect(last.camera.target[2]).toBeCloseTo(0, 8);
    expect(last.camera.fov).toBe(70);
  });

  test("人物按自己的轨道继续走位，静态人物保持原位", () => {
    const state = baseState({
      actors: [
        {
          id: "walker",
          label: "走动角色",
          color: "#fff",
          position: [0, 0, 0],
          rotationY: 0,
          height: 1.78,
          posePreset: "walk",
          keys: [
            { t: 0, x: 0, z: 0, yaw: 0, ease: "linear" },
            { t: 3, x: 3, z: 0, yaw: 90, ease: "linear" },
          ],
        },
        {
          id: "stayer",
          label: "静止角色",
          color: "#fff",
          position: [1, 0, -2],
          rotationY: Math.PI / 2,
          height: 1.68,
          posePreset: "idle",
        },
      ],
    });
    const plan = resolve(state);
    const first = plan.frameAt(0);
    expect(first.actors.walker.position).toEqual([0, 0, 0]);
    expect(first.actors.walker.rotationY).toBeCloseTo(0, 10);
    expect(first.actors.stayer).toEqual({ position: [1, 0, -2], rotationY: Math.PI / 2 });

    const last = plan.frameAt(71);
    const t = 71 / 24;
    expect(last.actors.walker.position[0]).toBeCloseTo(t, 10);
    expect(last.actors.walker.position[1]).toBe(0);
    expect(last.actors.walker.position[2]).toBe(0);
    expect(last.actors.walker.rotationY).toBeCloseTo((t / 3) * (Math.PI / 2), 10);
    expect(last.actors.stayer).toEqual({ position: [1, 0, -2], rotationY: Math.PI / 2 });
  });

  test("自定义输出画幅（2.39:1）取 A 机位数值", () => {
    const state = baseState();
    state.cameras[0].aspectRatio = 2.39;
    state.cameras[1].aspectRatio = "9:16";
    const plan = resolve(state);
    expect(plan.aspectRatio).toBe(2.39);
    expect(plan.frameAt(0).aspectRatio).toBe(2.39);
    expect(plan.frameAt(71).aspectRatio).toBe(2.39);
  });

  test("采样是纯函数：不改写场景、原关键帧与轨道", () => {
    const state = baseState({
      actors: [
        {
          id: "a1",
          label: "角色",
          color: "#fff",
          position: [0, 0, 0],
          rotationY: 0,
          height: 1.78,
          posePreset: "idle",
          keys: [{ t: 0, x: 0, z: 0, yaw: 0, ease: "smooth" }],
        },
      ],
      cameras: [
        {
          id: "cam-a",
          label: "A",
          position: [0, 1, 4],
          target: [0, 1, 0],
          fov: 50,
          aspectRatio: "16:9",
          keys: [
            {
              t: 0,
              x: 0,
              y: 1,
              z: 4,
              yaw: 0,
              pitch: 0,
              fov: 50,
              ease: "smooth",
            } satisfies CameraKey,
          ],
        },
        {
          id: "cam-b",
          label: "B",
          position: [2, 1, 4],
          target: [2, 1, 0],
          fov: 40,
          aspectRatio: "16:9",
          keys: [],
        },
      ],
    });
    const before = structuredClone(state);
    const plan = resolve(state);
    for (let i = 0; i < plan.frameCount; i++) plan.frameAt(i);
    expect(state).toEqual(before);
    expect(plan.frameCount).toBe(Math.round(state.duration * STAGE3D_FPS));
  });

  test("直接采样机位与人物：姿态计算不依赖预解析 plan", () => {
    const state = baseState();
    expect(sampleStage3DCamera(state.cameras[0], 0)).toEqual({
      position: [0, 1, 4],
      target: [0, 1, 0],
      fov: 50,
    });
    expect(
      sampleStage3DActor(
        {
          id: "a",
          label: "A",
          color: "#fff",
          position: [1, 0, 2],
          rotationY: Math.PI / 4,
          height: 1.78,
          posePreset: "idle",
        },
        2,
      ),
    ).toEqual({ position: [1, 0, 2], rotationY: Math.PI / 4 });
  });

  test("起止机位缺失或时长非法时返回错误，不拿别的机位顶替", () => {
    expect(resolveCameraMove(baseState({ startCameraId: undefined }))).toEqual({
      ok: false,
      error: "missing-start",
    });
    expect(resolveCameraMove(baseState({ startCameraId: "nope" }))).toEqual({
      ok: false,
      error: "missing-start",
    });
    expect(resolveCameraMove(baseState({ endCameraId: "nope" }))).toEqual({
      ok: false,
      error: "missing-end",
    });
    expect(resolveCameraMove(baseState({ endCameraId: undefined }))).toEqual({
      ok: false,
      error: "missing-end",
    });
    expect(resolveCameraMove(baseState({ duration: 0 }))).toEqual({
      ok: false,
      error: "invalid-duration",
    });
  });
});
