import { describe, expect, test } from "bun:test";

import type { FilingChannelDto, VirtualHumanDto } from "@/api/virtual-human/type";
import type { CanvasNodeData } from "@/types/canvas";
import type { AssetItem } from "@/utils/drama/assets";
import {
  defaultHumanName,
  enrollTarget,
  filterHumans,
  humanChannelState,
  humanCounts,
  humanOfAsset,
  humanPickGroups,
  imageFilings,
  pendingFilingImages,
  pickerCloseAction,
  readyImages,
  shouldPoll,
  validateHumanName,
} from "@/utils/virtual-human/virtual-human";

const asset = (id: string) => ({
  id,
  url: `/files/${id}`,
  kind: "image" as const,
  mimeType: "image/png",
  byteSize: 1,
  width: 10,
  height: 10,
  durationMs: null,
  fileName: `${id}.png`,
});

const human = (id: string, statuses: ("pending" | "active" | "failed")[]): VirtualHumanDto => ({
  id,
  name: `人${id}`,
  status: statuses.includes("active")
    ? "active"
    : statuses.includes("pending")
      ? "pending"
      : "failed",
  images: statuses.map((status, i) => ({
    id: `${id}-${i}`,
    asset: asset(`${id}${i}`),
    status,
    error: "",
    filings: [
      {
        channelKey: "ark",
        channelName: "火山方舟",
        site: "cn-beijing",
        siteLabel: "方舟",
        status,
        error: "",
      },
    ],
  })),
  createdAt: "2026-11-18T00:00:00Z",
});

describe("validateHumanName：真人名称", () => {
  test("去首尾空白后 1–30 字", () => {
    expect(validateHumanName("  迅哥儿 ")).toEqual({ ok: true, name: "迅哥儿" });
    expect(validateHumanName("   ").ok).toBe(false);
    expect(validateHumanName("长".repeat(31)).ok).toBe(false);
    expect(validateHumanName("长".repeat(30)).ok).toBe(true);
  });
});

describe("filterHumans / humanCounts：按状态筛选", () => {
  const list = [human("a", ["active", "pending"]), human("b", ["pending"]), human("c", ["failed"])];

  test("全部 / 可用 / 备案中 / 失败", () => {
    expect(filterHumans(list, "all").map((h) => h.id)).toEqual(["a", "b", "c"]);
    expect(filterHumans(list, "active").map((h) => h.id)).toEqual(["a"]);
    expect(filterHumans(list, "pending").map((h) => h.id)).toEqual(["b"]);
    expect(filterHumans(list, "failed").map((h) => h.id)).toEqual(["c"]);
  });

  test("各状态的数量", () => {
    expect(humanCounts(list)).toEqual({ all: 3, active: 1, pending: 1, failed: 1 });
  });
});

describe("shouldPoll：有图片审核中才轮询", () => {
  test("可用的真人里还有审核中的图片也要轮询", () => {
    expect(shouldPoll([human("a", ["active", "pending"])])).toBe(true);
    expect(shouldPoll([human("a", ["active", "failed"])])).toBe(false);
    expect(shouldPoll([])).toBe(false);
  });
});

describe("humanOfAsset / readyImages", () => {
  const list = [human("a", ["active", "pending", "failed"])];

  test("按素材 ID 找到所在的真人", () => {
    expect(humanOfAsset(list).get("a1")?.id).toBe("a");
    expect(humanOfAsset(list).get("zz")).toBeUndefined();
  });

  test("只取可用的图片，按顺序", () => {
    expect(readyImages(list[0]!).map((img) => img.asset?.id)).toEqual(["a0"]);
  });
});

describe("humanPickGroups：资产库弹框的真人库来源", () => {
  const list = [human("a", ["active", "pending", "failed"]), human("b", ["pending"])];

  test("按真人分组列出全部图片，备案中、失败的带不能选的原因", () => {
    const groups = humanPickGroups(list, "");
    expect(groups.map((g) => g.human.id)).toEqual(["a", "b"]);
    expect(groups[0]!.items.map((it) => [it.asset.id, it.reason])).toEqual([
      ["a0", null],
      ["a1", "备案中"],
      ["a2", "备案失败"],
    ]);
  });

  test("按名称搜索（忽略大小写和首尾空白），素材已删除的图片不列", () => {
    const named = [{ ...list[0]!, name: "Lu Xun" }, list[1]!];
    expect(humanPickGroups(named, "  lu ").map((g) => g.human.id)).toEqual(["a"]);
    const gone = [{ ...list[1]!, images: [{ ...list[1]!.images[0]!, asset: null }] }];
    expect(humanPickGroups(gone, "")).toEqual([]);
  });
});

describe("enrollTarget：短剧资产卡能不能加入真人库", () => {
  const item = (overrides: Partial<AssetItem> = {}): AssetItem => ({
    id: "n1",
    type: "character",
    name: "迅哥儿",
    look: "少年",
    label: "迅哥儿",
    episodes: [1],
    status: "done",
    data: { kind: "character", assetId: "11", src: "/files/a.png" } as CanvasNodeData,
    ...overrides,
  });

  test("已生成形象的角色卡：交出形象图，名称默认取角色名", () => {
    expect(enrollTarget(item())).toMatchObject({
      id: "11",
      url: "/files/a.png",
      kind: "image",
      fileName: "迅哥儿",
    });
  });

  test("没生成形象、生成中、失败、不是角色的都不行", () => {
    expect(
      enrollTarget(item({ status: "idle", data: { kind: "character" } as CanvasNodeData })),
    ).toBeNull();
    expect(enrollTarget(item({ status: "running" }))).toBeNull();
    expect(enrollTarget(item({ status: "error" }))).toBeNull();
    expect(enrollTarget(item({ type: "scene" }))).toBeNull();
    expect(
      enrollTarget(item({ data: { kind: "character", src: "/files/a.png" } as CanvasNodeData })),
    ).toBeNull();
  });
});

const ark: FilingChannelDto = {
  key: "ark",
  name: "火山方舟",
  site: "cn-beijing",
  siteLabel: "方舟",
};
const byteplus: FilingChannelDto = {
  key: "byteplus",
  name: "BytePlus",
  site: "ap-southeast-1",
  siteLabel: "BytePlus",
};

describe("imageFilings：图片在各渠道的备案", () => {
  test("没提交过的渠道补成 none，顺序跟随渠道", () => {
    const h = human("a", ["active"]);
    const got = imageFilings(h.images[0]!, [byteplus, ark]);
    expect(got.map((f) => [f.channelKey, f.status])).toEqual([
      ["byteplus", "none"],
      ["ark", "active"],
    ]);
    expect(got[0]!.siteLabel).toBe("BytePlus");
  });

  test("渠道被删掉的旧备案不显示", () => {
    const h = human("a", ["failed"]);
    expect(imageFilings(h.images[0]!, []).length).toBe(0);
  });
});

describe("humanChannelState / pendingFilingImages：按渠道看进度", () => {
  test("有一个渠道可用就是可用；全没提交是 none", () => {
    const h = human("a", ["active", "pending"]);
    expect(humanChannelState(h, "ark")).toBe("active");
    expect(humanChannelState(h, "byteplus")).toBe("none");
  });

  test("有渠道没提交或失败，就算还需要补交", () => {
    const ok = human("a", ["active"]);
    expect(pendingFilingImages([ok], [ark])).toBe(0);
    expect(pendingFilingImages([ok], [ark, byteplus])).toBe(1);
    const bad = human("b", ["failed"]);
    expect(pendingFilingImages([bad], [ark])).toBe(1);
  });
});

describe("defaultHumanName：文件名当真人名称", () => {
  test("去掉扩展名和 _ / - / 空格后的分段，最多 30 字", () => {
    expect(defaultHumanName("迅哥儿_正面.png")).toBe("迅哥儿");
    expect(defaultHumanName("林-黛玉-1.jpg")).toBe("林");
    expect(defaultHumanName(null)).toBe("");
    expect(defaultHumanName(`${"长".repeat(40)}.png`)).toHaveLength(30);
  });
});

describe("pickerCloseAction：批量加入的选图弹窗关闭", () => {
  test("刚确认过选图就进第二步，不能把第二步数据清掉", () => {
    expect(pickerCloseAction(true)).toBe("advance");
  });

  test("用户取消才整体关闭", () => {
    expect(pickerCloseAction(false)).toBe("dismiss");
  });
});
