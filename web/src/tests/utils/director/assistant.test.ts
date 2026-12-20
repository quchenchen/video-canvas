import { describe, expect, test } from "bun:test";
import {
  directorMessage,
  readDirectorMessage,
  assistantLayout,
  assistantUnavailable,
  stageSendBlock,
} from "@/utils/director/assistant";
import { createDefaultScene } from "@/utils/director/scene";
import { useDirectorStore } from "@/store/director";

describe("导演台内的小镜", () => {
  test("消息绑定当前节点和机位，单独传选中的舞台对象，保留原话且重发只绑定一次", () => {
    const ctx = { nodeId: 'dir"2', cameraId: "c1", selectedId: "a2" };
    const message = directorMessage(ctx, "  两人对坐\n加侧逆光  ");
    expect(message.startsWith('【当前 3D 导演台】nodeId="dir\\"2"')).toBe(true);
    expect(message).toContain('activeCameraId="c1"');
    expect(message).toContain('selectedId="a2"');
    expect(message).toContain("只修改当前导演台");
    expect(readDirectorMessage(message)).toEqual({
      nodeId: ctx.nodeId,
      text: "两人对坐\n加侧逆光",
    });
    expect(readDirectorMessage("普通画布对话")).toBeNull();
    expect(readDirectorMessage("【当前 3D 导演台】nodeId=错误格式\n原话")).toBeNull();
    expect(directorMessage({ nodeId: "another" }, message)).toBe(
      directorMessage({ nodeId: "another" }, "两人对坐\n加侧逆光"),
    );
  });
  test("先判权限，再判模型；没有模型时说明原因", () => {
    expect(assistantUnavailable(false, null)).toContain("权限");
    expect(assistantUnavailable(true, null)).toContain("加载");
    expect(assistantUnavailable(true, 0)).toContain("模型");
    expect(assistantUnavailable(true, 1)).toBeNull();
  });
  test("编辑器脏稿、临时姿态、冲突、只读、旧 v1 与导出均不能发起搭建", () => {
    const s = useDirectorStore.getState();
    s.open("d", createDefaultScene());
    try {
      const current = useDirectorStore.getState();
      expect(stageSendBlock(current, "confirmed")).toBeNull();
      expect(stageSendBlock({ ...current, storedKind: "v1" }, "confirmed")).toContain("升级");
      expect(stageSendBlock({ ...current, readOnlyReason: "shared" }, "confirmed")).toContain(
        "只读",
      );
      expect(stageSendBlock({ ...current, exporting: true }, "confirmed")).toContain("导出");
      expect(
        stageSendBlock({ ...current, pending: { p: { x: 0, z: 0, yaw: 0 } } }, "confirmed"),
      ).toContain("关键帧");
      expect(stageSendBlock(current, "conflict")).toContain("冲突");
      expect(stageSendBlock(current, "local-draft")).toContain("同步");
      s.updateExtras({ lightingPreset: "golden" });
      expect(stageSendBlock(useDirectorStore.getState(), "confirmed")).toContain("同步");
    } finally {
      s.reset();
    }
  });
  test("宽屏让出对话空间，窄屏使用抽屉，短屏不让输入框挤掉视口", () => {
    const normal = assistantLayout({ width: 1280, height: 720 }, true, false);
    expect(normal.barHeight).toBeGreaterThan(0);
    expect(normal.width).toBe(0);
    const chat = assistantLayout({ width: 1280, height: 720 }, true, true);
    expect(chat.width).toBeGreaterThanOrEqual(360);
    expect(chat.drawer).toBe(false);
    expect(chat.barHeight).toBe(0);
    expect(assistantLayout({ width: 768, height: 1024 }, true, true).drawer).toBe(true);
    expect(assistantLayout({ width: 390, height: 844 }, true, true).width).toBe(0);
    expect(assistantLayout({ width: 812, height: 316 }, true, false).barHeight).toBe(0);
    expect(assistantLayout({ width: 1440, height: 900 }, false, false).barHeight).toBe(0);
  });
});
