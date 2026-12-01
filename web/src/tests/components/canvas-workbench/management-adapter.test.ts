import { expect, spyOn, test } from "bun:test";
import {
  createCanvasArchiveAdapter,
  createCanvasModeAdapter,
  leaveCanvasAccess,
} from "@/hooks/use-canvas-collaboration-adapters";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";

test("关闭协作丢失回复时根据所有者确认版本对账", async () => {
  const failure = new Error("回复丢失");
  const put = spyOn(service, "put").mockRejectedValue(failure);
  const read = spyOn(service, "get").mockResolvedValue({
    revision: 9,
    epoch: 2,
    currentActive: false,
  });
  try {
    const adapter = createCanvasModeAdapter("canvas");
    expect(await adapter.set(8, false, "preview")).toEqual({
      active: false,
      epoch: 2,
      revision: 9,
    });
    expect(read.mock.calls[0]?.slice(0, 2)).toEqual([
      "/canvas/canvas/collaboration/mode",
      { active: false },
    ]);
    read.mockResolvedValueOnce({ revision: 8, epoch: 1, currentActive: true });
    await expect(adapter.set(8, false, "preview")).rejects.toBe(failure);
    expect(put).toHaveBeenCalledTimes(2);
  } finally {
    put.mockRestore();
    read.mockRestore();
  }
});

test("只根据同一确认摘要的归档收据判断丢失的响应", async () => {
  const failure = new Error("回复丢失");
  const post = spyOn(service, "post").mockRejectedValue(failure);
  const read = spyOn(service, "get").mockResolvedValue({ archived: true });
  let completed = 0;
  try {
    const preview = { title: "画布", revision: 8, preview: "a".repeat(64), editors: 2, viewers: 1 };
    const adapter = createCanvasArchiveAdapter("canvas", () => completed++, 1);
    await adapter.archive(preview);
    expect(completed).toBe(1);
    expect(read.mock.calls[0]?.[1]).toEqual({ archive_receipt: preview.preview });
    read.mockRejectedValueOnce(new ApiError("无权限", 30001, 404));
    await expect(adapter.archive(preview)).rejects.toBe(failure);
    expect(completed).toBe(1);
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    post.mockRestore();
    read.mockRestore();
  }
});

test("退出丢失回复时复核本人共享权限，不自动重复删除", async () => {
  const failure = new Error("回复丢失");
  const remove = spyOn(service, "delete").mockRejectedValue(failure);
  const read = spyOn(service, "get").mockRejectedValueOnce(new ApiError("无共享权限", 30001, 404));
  try {
    await leaveCanvasAccess("canvas");
    expect(read.mock.calls[0]?.[1]).toEqual({ access_only: true });
    read.mockResolvedValueOnce(undefined);
    await expect(leaveCanvasAccess("canvas")).rejects.toBe(failure);
    expect(remove).toHaveBeenCalledTimes(2);
  } finally {
    remove.mockRestore();
    read.mockRestore();
  }
});
