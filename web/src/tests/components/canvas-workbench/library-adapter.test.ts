import { expect, mock, spyOn, test } from "bun:test";

import { addCollaboratorCanvasAsset } from "@/hooks/canvas-library-adapter";
import type { CanvasNodeData } from "@/types";
import service from "@/utils/requests/service";

test("协作入库命令先校验授权，再在同步成功后按当前代数复制", async () => {
  const node: CanvasNodeData = { kind: "video", label: "镜头", assetId: "12", status: "done" };
  const flush = mock(async () => true);
  const copy = spyOn(service, "post").mockResolvedValue(undefined);
  try {
    await expect(
      addCollaboratorCanvasAsset("fixture", 8, () => false, flush, "shot", node, null),
    ).rejects.toThrow("加入资产库需所有者授权");
    expect(flush).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();

    flush.mockResolvedValueOnce(false);
    await expect(
      addCollaboratorCanvasAsset("fixture", 9, () => true, flush, "shot", node, null),
    ).rejects.toThrow("画布尚未同步");
    expect(copy).not.toHaveBeenCalled();

    await addCollaboratorCanvasAsset(
      "fixture",
      9,
      () => true,
      flush,
      "shot",
      node,
      "folder",
      "新名称",
    );
    expect(flush).toHaveBeenCalledTimes(2);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith(
      "/canvas/fixture/collaboration/library",
      { epoch: 9, nodeId: "shot", asset_id: 12, folder_id: "folder", name: "新名称" },
      expect.any(Object),
    );
  } finally {
    copy.mockRestore();
  }
});
