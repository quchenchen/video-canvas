import { describe, expect, test } from "bun:test";

import type { Stage3DState } from "@/types";
import { DEG } from "@/utils/director/sample";
import {
  cameraMoveFrameAt,
  cameraMoveFrameAtFrame,
  cameraMovePlan,
  cameraMovePoseAt,
  cameraMovePoseAtFrame,
  cameraPoseFrom3D,
  hasCameraMove,
} from "@/utils/stage3d/camera-bridge";

const base: Stage3DState = {
  version: 2,
  duration: 3,
  activeCameraId: "a",
  actors: [
    {
      id: "p1",
      label: "人物",
      color: "#ffffff",
      position: [0, 0, 0],
      rotationY: 0,
      height: 1.7,
      posePreset: "stand",
      keys: [
        { x: 0, z: 0, yaw: 0, t: 0, ease: "linear" },
        { x: 2, z: 0, yaw: 90, t: 3, ease: "linear" },
      ],
    },
  ],
  cameras: [
    {
      id: "a",
      label: "A",
      position: [0, 2, 8],
      target: [0, 1, 0],
      fov: 50,
      aspectRatio: "16:9",
      keys: [
        { x: 0, y: 2, z: 8, yaw: 0, pitch: 0, fov: 50, t: 0, ease: "linear" },
        { x: 3, y: 2, z: 8, yaw: 0, pitch: 0, fov: 50, t: 3, ease: "linear" },
      ],
    },
    {
      id: "b",
      label: "B",
      position: [6, 2, 6],
      target: [1, 1, 0],
      fov: 35,
      aspectRatio: "9:16",
      keys: [
        { x: 0, y: 2, z: 2, yaw: 0, pitch: 0, fov: 70, t: 0, ease: "linear" },
        { x: 6, y: 2, z: 6, yaw: 20, pitch: -10, fov: 35, t: 3, ease: "linear" },
      ],
    },
  ],
  props: [],
  startCameraId: "a",
  endCameraId: "b",
  cameraMoveEasing: "linear",
};

describe("A→B 运镜姿态桥接", () => {
  test("3D 姿态换算回 yaw/pitch 与位置、FOV", () => {
    const pose = cameraPoseFrom3D({
      position: [0, 2, 5],
      target: [0, 1, 0],
      fov: 42,
    });
    expect(pose.x).toBe(0);
    expect(pose.y).toBe(2);
    expect(pose.z).toBe(5);
    expect(pose.yaw).toBeCloseTo(0, 6);
    expect(pose.pitch).toBeCloseTo(Math.atan2(-1, 5) / DEG, 6);
    expect(pose.fov).toBe(42);
  });

  test("首帧取 A 的起始姿态，末帧精确抵达 B 结束姿态与 FOV", () => {
    const first = cameraMovePoseAt(base, "a", 0);
    const last = cameraMovePoseAt(base, "a", base.duration);
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    // A 有轨道：t=0 取 A 的第一帧（x=0），不是静态位置
    expect(first!.x).toBeCloseTo(0, 6);
    expect(first!.z).toBeCloseTo(8, 6);
    expect(first!.fov).toBeCloseTo(50, 6);
    // B 有轨道：t=duration 取 B 的最后一帧（x=6, z=6, fov=35）
    expect(last!.x).toBeCloseTo(6, 6);
    expect(last!.z).toBeCloseTo(6, 6);
    expect(last!.fov).toBeCloseTo(35, 6);
  });

  test("3 秒 24fps 第 72 帧（t=71/24）与 t=duration 都是末帧抵达 B", () => {
    const finalFrame = cameraMovePoseAt(base, "a", 71 / 24);
    const end = cameraMovePoseAt(base, "a", base.duration);
    expect(finalFrame!.x).toBeCloseTo(end!.x, 6);
    expect(finalFrame!.z).toBeCloseTo(end!.z, 6);
    expect(finalFrame!.fov).toBeCloseTo(end!.fov, 6);
  });

  test("线性缓动按帧量化进度 u=i/(N-1) 插值位置、目标点与 FOV", () => {
    // t=1.5s -> floor(1.5*24)=36 帧；N=72，进度 u=36/71
    const u = 36 / 71;
    const half = cameraMovePoseAt(base, "a", 1.5)!;
    // A(t=0): [0,2,8] -> B(t=3): [6,2,6]；位置 [6u, 2, 8-2u]，FOV 50-15u
    expect(half.x).toBeCloseTo(6 * u, 6);
    expect(half.y).toBeCloseTo(2, 6);
    expect(half.z).toBeCloseTo(8 - 2 * u, 6);
    expect(half.fov).toBeCloseTo(50 - 15 * u, 6);
    // 同一帧内的播放头时间取同一帧姿态
    expect(cameraMovePoseAt(base, "a", 36 / 24)).toEqual(half);
  });

  test("缓入缓出默认比线性慢热慢停，进度走 smoothstep", () => {
    const u = 18 / 71;
    const linear = cameraMovePoseAt(base, "a", 0.75)!;
    const eased = cameraMovePoseAt({ ...base, cameraMoveEasing: undefined }, "a", 0.75)!;
    expect(linear.x).toBeCloseTo(6 * u, 6);
    expect(eased.x).toBeCloseTo(6 * (u * u * (3 - 2 * u)), 6);
    expect(eased.x).toBeLessThan(linear.x);
  });

  test("只对起点机位生效，其他机位、缺失起止或时长非法返回 undefined", () => {
    expect(cameraMovePoseAt(base, "b", 0.5)).toBeUndefined();
    expect(cameraMovePoseAt({ ...base, startCameraId: undefined }, "a", 0.5)).toBeUndefined();
    expect(cameraMovePoseAt({ ...base, endCameraId: undefined }, "a", 0.5)).toBeUndefined();
    expect(cameraMovePoseAt({ ...base, startCameraId: "missing" }, "a", 0.5)).toBeUndefined();
    expect(cameraMovePoseAt(null, "a", 0.5)).toBeUndefined();
    expect(cameraMovePoseAt({ ...base, duration: 0 }, "a", 0.5)).toBeUndefined();
  });

  test("不修改传入的 Stage3D 状态", () => {
    const snapshot = JSON.stringify(base);
    cameraMovePoseAt(base, "a", 1.2);
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});

describe("导出用整数帧索引采样", () => {
  test("第 7 帧按 frameAt(7) 取姿态，不被浮点 floor 扣成第 6 帧", () => {
    const frame = cameraMovePoseAtFrame(base, "a", 7)!;
    const u = 7 / 71;
    expect(frame.x).toBeCloseTo(6 * u, 6);
    expect(frame.z).toBeCloseTo(8 - 2 * u, 6);
    expect(frame.fov).toBeCloseTo(50 - 15 * u, 6);
  });

  test("2.5 秒导出的末帧（第 59 帧）精确抵达 B", () => {
    const short = {
      ...base,
      duration: 2.5,
      cameras: base.cameras.map((camera) => ({
        ...camera,
        keys: [],
        ...(camera.id === "b" ? { position: [6, 2, 6] as [number, number, number] } : {}),
      })),
    };
    const last = cameraMovePoseAtFrame(short, "a", 59)!;
    expect(last.x).toBeCloseTo(6, 6);
    expect(last.z).toBeCloseTo(6, 6);
    expect(last.fov).toBeCloseTo(35, 6);
  });
});

describe("运镜完整帧与计划缓存", () => {
  test("完整帧同时返回相机与按同一量化帧时间采样的人物", () => {
    const frame = cameraMoveFrameAt(base, "a", 1.01);
    expect(frame).toBeDefined();
    // floor(1.01 * 24) = 24 -> 帧时间 24/24 = 1s
    expect(frame!.time).toBeCloseTo(1, 6);
    expect(frame!.actors.p1.position[0]).toBeCloseTo(2 / 3, 6);
    expect(cameraPoseFrom3D(frame!.camera)).toEqual(cameraMovePoseAt(base, "a", 1.01));
    expect(cameraMovePoseAtFrame(base, "a", 7)).toEqual(
      cameraPoseFrom3D(cameraMoveFrameAtFrame(base, "a", 7)!.camera),
    );
  });

  test("轻量判断当前机位是否需要套用 A→B 运镜", () => {
    expect(hasCameraMove(base, "a")).toBe(true);
    expect(hasCameraMove(base, "b")).toBe(false);
    expect(hasCameraMove({ startCameraId: "a", endCameraId: "a" }, "a")).toBe(false);
    expect(hasCameraMove({ startCameraId: "a" }, "a")).toBe(false);
    expect(hasCameraMove(null, "a")).toBe(false);
  });

  test("同一份状态对象复用解析好的运镜计划", () => {
    expect(cameraMovePlan(base, "a")).toBe(cameraMovePlan(base, "a"));
    expect(cameraMovePlan(base, "b")).toBeUndefined();
    expect(cameraMovePlan({ ...base }, "a")).not.toBe(cameraMovePlan(base, "a"));
  });
});
