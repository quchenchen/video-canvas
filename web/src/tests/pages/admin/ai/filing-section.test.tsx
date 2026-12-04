import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ChannelFilingView } from "@/api/admin/ai/type.d";
import { FilingSection } from "@/pages/admin/ai/channels/filing-section";
import { emptyChannelForm } from "@/utils/admin/channel-form";

const baseUrl = "https://ark.cn-beijing.volces.com/api/v3";
const filing: ChannelFilingView = {
  enabled: true,
  group_id: "",
  project_name: "studio",
  site: "cn-beijing",
  access_key_set: true,
  secret_key_set: true,
};

const render = (props: Partial<React.ComponentProps<typeof FilingSection>> = {}) =>
  renderToStaticMarkup(
    <FilingSection
      channelKey="ark"
      form={{ ...emptyChannelForm(), baseUrl, filingEnabled: true, filingProjectName: "studio" }}
      savedBaseUrl={baseUrl}
      filing={filing}
      accessKey=""
      secretKey=""
      errors={{}}
      disabled={false}
      hasChanges={false}
      initializing={false}
      onInitialize={() => {}}
      onPatch={() => {}}
      onAccessKey={() => {}}
      onSecretKey={() => {}}
      {...props}
    />,
  );

describe("编辑渠道的虚拟人像库", () => {
  test("已保存的密钥只显示配置状态和更换入口", () => {
    const html = render();
    expect(html).toContain("密钥已配置");
    expect(html).toContain("更换密钥");
    expect(html).not.toContain('type="password"');
  });

  test("空素材组允许先选择已有组，有草稿时初始化会提示先保存", () => {
    const html = render({ hasChanges: true });
    expect(html).toContain("选择已有素材组");
    expect(html).toContain("保存并初始化 AIGC 素材组");
    expect(html).not.toContain("校验素材组");
  });

  test("初始化绑定后展示组信息以及创建或复用结果", () => {
    for (const created of [true, false]) {
      const html = render({
        form: { ...emptyChannelForm(), baseUrl, filingEnabled: true, filingGroupId: "group-id" },
        initialization: {
          created,
          site: "cn-beijing",
          group: { id: "group-id", name: "角色素材", project: "default", type: "AIGC" },
        },
      });
      expect(html).toContain("角色素材");
      expect(html).toContain("group-id");
      expect(html).toContain(created ? "已创建并绑定 AIGC 素材组" : "已复用并绑定 AIGC 素材组");
      expect(html).toContain("校验素材组");
      expect(html).not.toContain("初始化 AIGC 素材组");
    }
  });
});
