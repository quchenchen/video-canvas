import { describe, expect, mock, test } from "bun:test";

import type { ChannelView } from "@/api/admin/ai/type.d";
import { persistChannelEdit } from "@/utils/admin/channel-filing";

const channel: ChannelView = {
  key: "ark",
  name: "方舟",
  base_url: "https://ark.cn-beijing.volces.com/api/v3",
  headers: {},
  rate_limit: null,
  enabled: true,
  sort: 0,
  secret_set: true,
  secret_key_set: false,
  created_at: "",
  updated_at: "",
  filing: {
    enabled: false,
    group_id: "",
    project_name: "default",
    site: "cn-beijing",
    access_key_set: false,
    secret_key_set: false,
  },
};

function setup() {
  const calls: string[] = [];
  const filing = { enabled: true, project_name: "studio", group_id: "" };
  const group = { id: "group-studio", name: "人像素材", type: "AIGC", project: "studio" };
  const onPersisted = mock((_view: ChannelView, _keysSaved: boolean) => {});
  return {
    calls,
    update: { filing },
    keys: { access: "draft-ak", secret: "draft-sk" },
    actions: {
      update: mock(async () => {
        calls.push("save configuration");
        return { ...channel, filing: { ...channel.filing!, ...filing } };
      }),
      saveKeys: mock(async (_key: string, _access: string, _secret: string) => {
        calls.push("save credentials");
      }),
      initialize: mock(async () => {
        calls.push("initialize");
        return { site: "cn-beijing", created: true, group };
      }),
      onPersisted,
    },
  };
}

describe("保存渠道并初始化素材组", () => {
  test("先保存新项目和草稿密钥，再绑定并返回已校验的素材组", async () => {
    const { calls, update, keys, actions } = setup();
    const result = await persistChannelEdit(channel, update, keys, true, actions);

    expect(calls).toEqual(["save configuration", "save credentials", "initialize"]);
    expect(actions.saveKeys).toHaveBeenCalledWith("ark", "draft-ak", "draft-sk");
    expect(actions.onPersisted.mock.calls[2]?.[0].filing).toMatchObject({
      group_id: "group-studio",
      project_name: "studio",
      access_key_set: true,
      secret_key_set: true,
    });
    expect(result?.group?.id).toBe("group-studio");
  });

  test("密钥保存失败时保留已保存的配置，并且不会用旧密钥初始化", async () => {
    const { update, keys, actions } = setup();
    actions.saveKeys.mockRejectedValueOnce(new Error("保存密钥失败"));

    await expect(persistChannelEdit(channel, update, keys, true, actions)).rejects.toThrow();
    expect(actions.onPersisted).toHaveBeenCalledTimes(1);
    expect(actions.onPersisted.mock.calls[0]?.[0].filing?.project_name).toBe("studio");
    expect(actions.initialize).not.toHaveBeenCalled();
  });

  test("初始化请求失败后仍保留已保存的配置和密钥，可直接重试初始化", async () => {
    const { update, keys, actions } = setup();
    actions.initialize.mockRejectedValueOnce(new Error("请求超时"));

    await expect(persistChannelEdit(channel, update, keys, true, actions)).rejects.toThrow();
    const saved = actions.onPersisted.mock.calls[1]?.[0];
    expect(saved?.filing?.secret_key_set).toBe(true);
    if (!saved) throw new Error("密钥状态未保存");
    await persistChannelEdit(saved, {}, undefined, true, actions);
    expect(actions.update).toHaveBeenCalledTimes(1);
    expect(actions.saveKeys).toHaveBeenCalledTimes(1);
    expect(actions.initialize).toHaveBeenCalledTimes(2);
  });
});
