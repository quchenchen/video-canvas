import { afterEach, describe, expect, spyOn, test, type Mock } from "bun:test";

import {
  deleteAsset,
  getAssetReferences,
  getUnavailableAudioAssetIds,
  mapAsset,
} from "@/api/asset";
import service from "@/utils/requests/service";
import { ApiError } from "@/utils/requests/request";
import { categoryOf } from "@/components/canvas-editor/character-voice-delete-dialog";

describe("音色资产引用与删除 API", () => {
  test("短剧片段的音频引用归到镜头位置", () => {
    expect(categoryOf("drama_segment_audio")).toBe("镜头位置");
    expect(categoryOf("audio_parameter")).toBe("音频节点");
  });
  let get: Mock<typeof service.get> | undefined;
  let request: Mock<typeof service.request> | undefined;

  afterEach(() => {
    get?.mockRestore();
    request?.mockRestore();
  });

  test("AssetView 的 source 映射到前端，旧响应仍可读取", () => {
    expect(
      mapAsset({ id: 1, kind: "audio", url: "/files/voice.wav", source: "upload" }),
    ).toMatchObject({ id: "1", source: "upload" });
    expect(mapAsset({ id: 2, kind: "audio", url: "/files/legacy.wav" })).not.toHaveProperty(
      "source",
    );
  });

  test("读取引用并映射为 camelCase 结构", async () => {
    get = spyOn(service, "get") as unknown as Mock<typeof service.get>;
    get
      .mockResolvedValueOnce({
        items: [
          {
            type: "shot",
            title: "第 1 集 · 镜头 03",
            location: "00:42–00:49 · 母亲对白",
            canvas_title: "短剧画布",
            node_id: "n1",
            episode_number: 1,
            shot_number: "03",
          },
        ],
        confirmation_token: "token-1",
      } as never)
      .mockResolvedValueOnce({ items: null, confirmationToken: null } as never);

    await expect(getAssetReferences("voice-1")).resolves.toEqual({
      items: [
        {
          type: "shot",
          title: "第 1 集 · 镜头 03",
          location: "00:42–00:49 · 母亲对白",
          canvasTitle: "短剧画布",
          nodeId: "n1",
          episodeNumber: 1,
          shotNumber: "03",
        },
      ],
      confirmationToken: "token-1",
    });
    await expect(getAssetReferences("voice-2")).resolves.toEqual({
      items: [],
      confirmationToken: "",
    });
    expect(get).toHaveBeenCalledWith("/assets/voice-1/references");
    expect(get).toHaveBeenCalledWith("/assets/voice-2/references");
  });

  test("引用冲突后，第二次删除使用错误响应里的最新确认令牌", async () => {
    request = spyOn(service, "request") as unknown as Mock<typeof service.request>;
    request
      .mockRejectedValueOnce(
        new ApiError("素材仍被引用", 40016, 409, {
          code: 40016,
          msg: "确认令牌已过期",
          data: {
            items: [{ type: "character", title: "角色卡", location: "角色卡 · 林默" }],
            confirmation_token: "token-2",
          },
        }),
      )
      .mockResolvedValueOnce(undefined as never);

    await expect(
      deleteAsset("voice-2", { confirmationToken: "token-1", silent: true }),
    ).rejects.toMatchObject({ status: 409, code: 40016 });
    await deleteAsset("voice-2", { confirmationToken: "token-2" });

    expect(request).toHaveBeenNthCalledWith(1, {
      url: "/assets/voice-2",
      method: "delete",
      params: { confirmation_token: "token-1" },
      silent: true,
    });
    expect(request).toHaveBeenNthCalledWith(2, {
      url: "/assets/voice-2",
      method: "delete",
      params: { confirmation_token: "token-2" },
    });
  });

  test("没有确认令牌时也发送空 confirmation_token", async () => {
    request = spyOn(service, "request") as unknown as Mock<typeof service.request>;
    request.mockResolvedValueOnce(undefined as never);

    await deleteAsset("voice-3");

    expect(request).toHaveBeenCalledWith({
      url: "/assets/voice-3",
      method: "delete",
      params: { confirmation_token: "" },
    });
  });

  test("音色可用性按接口上限分批，去重并忽略非法素材 ID", async () => {
    const post = spyOn(service, "post");
    post
      .mockResolvedValueOnce({ unavailable_ids: [1] })
      .mockResolvedValueOnce({ unavailable_ids: [201] });
    try {
      const ids = Array.from({ length: 201 }, (_, index) => String(index + 1));
      expect(await getUnavailableAudioAssetIds([...ids, "1", "abc", "0"])).toEqual(
        new Set(["1", "201"]),
      );
      expect(
        post.mock.calls.map(([, body]) => (body as { asset_ids: number[] }).asset_ids.length),
      ).toEqual([200, 1]);
    } finally {
      post.mockRestore();
    }
  });
});
