import { describe, expect, test } from "bun:test";

import { LOAD_TIMEOUT_MS, nextFacadePhase } from "@/utils/canvas/video-facade-state";

describe("nextFacadePhase：视频节点封面 ⇄ 视频的状态机", () => {
  test("封面点击播放进入加载中", () => {
    expect(nextFacadePhase("idle", "play")).toBe("loading");
  });

  test("加载中首帧就绪进入播放", () => {
    expect(nextFacadePhase("loading", "ready")).toBe("playing");
  });

  test("加载中重复点击不会重置状态", () => {
    expect(nextFacadePhase("loading", "play")).toBe("loading");
  });

  test("加载失败或超时退回封面", () => {
    expect(nextFacadePhase("loading", "error")).toBe("idle");
    expect(nextFacadePhase("playing", "error")).toBe("idle");
  });

  test("节点未选中：加载中、播放中都退回封面", () => {
    expect(nextFacadePhase("loading", "deactivate")).toBe("idle");
    expect(nextFacadePhase("playing", "deactivate")).toBe("idle");
  });

  test("名额池回收：退回封面", () => {
    expect(nextFacadePhase("playing", "revoke")).toBe("idle");
  });

  test("封面状态收到与封面无关的事件保持不变", () => {
    expect(nextFacadePhase("idle", "ready")).toBe("idle");
    expect(nextFacadePhase("idle", "error")).toBe("idle");
    expect(nextFacadePhase("idle", "deactivate")).toBe("idle");
  });

  test("已在播放时迟到的 ready 不改变状态", () => {
    expect(nextFacadePhase("playing", "ready")).toBe("playing");
  });
});

test("加载超时保留 15 秒，首帧到达无需满足最短加载时长", () => {
  expect(LOAD_TIMEOUT_MS).toBe(15_000);
  expect(nextFacadePhase(nextFacadePhase("idle", "play"), "ready")).toBe("playing");
});
