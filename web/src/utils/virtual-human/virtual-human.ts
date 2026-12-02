import { VIRTUAL_HUMAN_NAME_MAX } from "@/api/virtual-human";
import type { AssetDto } from "@/api/asset/type";
import type { AssetItem } from "@/utils/drama/assets";
import type {
  ChannelFilingState,
  FilingChannelDto,
  FilingStatus,
  VirtualHumanDto,
  VirtualHumanImageDto,
} from "@/api/virtual-human/type";

/** 名称校验结果：通过时带去掉首尾空白后的名称，不通过时带可直接展示的原因 */
export type HumanNameResult = { ok: true; name: string } | { ok: false; message: string };

/**
 * 校验真人名称：去首尾空白后 1–30 字（按字符计）。
 * @param raw 输入框里的原文
 * @returns 校验结果
 */
export function validateHumanName(raw: string): HumanNameResult {
  const name = raw.trim();
  if (!name) return { ok: false, message: "请输入名称" };
  if (Array.from(name).length > VIRTUAL_HUMAN_NAME_MAX) {
    return { ok: false, message: `名称最多 ${VIRTUAL_HUMAN_NAME_MAX} 个字` };
  }
  return { ok: true, name };
}

/** 备案状态的展示文案 */
export const FILING_LABEL: Record<FilingStatus, string> = {
  pending: "备案中",
  active: "可用",
  failed: "失败",
};

/** 单个渠道上的备案文案：多一个「未提交」（管理员后来才启用的渠道） */
export const CHANNEL_FILING_LABEL: Record<ChannelFilingState, string> = {
  ...FILING_LABEL,
  none: "未提交",
};

/** 图片在一个渠道上的备案视图：渠道没提交过时 status 为 none */
export type ChannelFilingView = {
  /** 渠道 key */
  channelKey: string;
  /** 渠道显示名 */
  channelName: string;
  /** 站点短标签：方舟 / BytePlus */
  siteLabel: string;
  /** 这个渠道上的状态 */
  status: ChannelFilingState;
  /** 失败原因 */
  error: string;
};

/**
 * 把一张图片的备案记录与当前可备案渠道对齐：没提交过的渠道补成 none，让用户看得见「还差哪个渠道」。
 * 渠道已被管理员删掉的备案不列（它的凭证已经拿不到，也无法再提交）。
 * @param image 真人图片
 * @param channels 当前可备案的渠道
 * @returns 每个渠道一条，顺序与渠道一致
 */
export function imageFilings(
  image: VirtualHumanImageDto,
  channels: FilingChannelDto[],
): ChannelFilingView[] {
  return channels.map((c) => {
    const filing = image.filings.find((f) => f.channelKey === c.key);
    return {
      channelKey: c.key,
      channelName: c.name,
      siteLabel: c.siteLabel,
      status: filing?.status ?? "none",
      error: filing?.error ?? "",
    };
  });
}

/** 渠道的悬停说明：站点 + 渠道名，同站多渠道时也能分清 */
export const channelTitle = (c: { siteLabel: string; name: string }) =>
  c.name && c.name !== c.siteLabel ? `${c.siteLabel} · ${c.name}` : c.siteLabel;

/**
 * 一个真人在某个渠道上的整体状态：任一图片可用就是可用，否则有审核中的算审核中，
 * 否则有失败的算失败，全都没提交过是 none。
 * @param human 真人
 * @param channelKey 渠道 key
 */
export function humanChannelState(human: VirtualHumanDto, channelKey: string): ChannelFilingState {
  let state: ChannelFilingState = "none";
  for (const img of human.images) {
    const filing = img.filings.find((f) => f.channelKey === channelKey);
    if (!filing) continue;
    if (filing.status === "active") return "active";
    if (filing.status === "pending") state = "pending";
    else if (state !== "pending") state = "failed";
  }
  return state;
}

/**
 * 还需要补交 / 重试的图片数：有渠道没提交过，或在该渠道上失败。
 * @param humans 全部真人
 * @param channels 当前可备案的渠道
 */
export function pendingFilingImages(
  humans: VirtualHumanDto[],
  channels: FilingChannelDto[],
): number {
  let n = 0;
  for (const h of humans) {
    for (const img of h.images) {
      const needs = channels.some((c) => {
        const f = img.filings.find((x) => x.channelKey === c.key);
        return !f || f.status === "failed";
      });
      if (needs) n += 1;
    }
  }
  return n;
}

/**
 * 素材文件名 → 默认真人名称：去掉扩展名与「_正面」这类分段，只留第一段，最多 30 字。
 * @param fileName 素材文件名
 */
export function defaultHumanName(fileName: string | null | undefined): string {
  const base = (fileName ?? "").replace(/\.[^.]+$/, "");
  const first = base.split(/[_\-\s]/)[0] ?? "";
  return Array.from(first).slice(0, VIRTUAL_HUMAN_NAME_MAX).join("");
}

/** 真人库的筛选：全部或某个整体状态 */
export type HumanFilter = "all" | FilingStatus;

/**
 * 按整体状态筛选真人，保持原顺序
 * @param humans 全部真人
 * @param filter 筛选条件
 * @returns 符合条件的真人
 */
export function filterHumans(humans: VirtualHumanDto[], filter: HumanFilter): VirtualHumanDto[] {
  return filter === "all" ? humans : humans.filter((h) => h.status === filter);
}

/**
 * 各筛选条件下的真人数，显示在筛选标签上
 * @param humans 全部真人
 * @returns 每个筛选条件的数量
 */
export function humanCounts(humans: VirtualHumanDto[]): Record<HumanFilter, number> {
  const counts: Record<HumanFilter, number> = {
    all: humans.length,
    active: 0,
    pending: 0,
    failed: 0,
  };
  for (const h of humans) counts[h.status] += 1;
  return counts;
}

/**
 * 是否需要轮询审核结果：任意一张图片还在审核中（方舟没有回调，只能轮询）
 * @param humans 全部真人
 * @returns 有审核中的图片时为 true
 */
export function shouldPoll(humans: VirtualHumanDto[]): boolean {
  return humans.some((h) => h.images.some((img) => img.status === "pending"));
}

/**
 * 素材 ID → 所在的真人，资产库卡片据此显示「真人 · 名字」、不再提供「加入真人库」
 * @param humans 全部真人
 * @returns 素材 ID 到真人的映射
 */
export function humanOfAsset(humans: VirtualHumanDto[]): Map<string, VirtualHumanDto> {
  const map = new Map<string, VirtualHumanDto>();
  for (const h of humans) {
    for (const img of h.images) {
      if (img.asset) map.set(img.asset.id, h);
    }
  }
  return map;
}

/**
 * 真人里备案可用的图片（按顺序，第一张是封面）：引入到角色卡时只带这些
 * @param human 真人
 * @returns 可用且素材还在的图片
 */
export function readyImages(human: VirtualHumanDto): VirtualHumanImageDto[] {
  return human.images.filter((img) => img.status === "active" && img.asset !== null);
}

/** 资产库弹框「真人库」来源里的一张图 */
export type HumanPickItem = {
  /** 图片 ID */
  imageId: string;
  /** 素材 */
  asset: AssetDto;
  /** 不能选的原因：备案中、备案失败；null 表示可以选 */
  reason: string | null;
};

/** 资产库弹框「真人库」来源里的一个真人和它的图片 */
export type HumanPickGroup = {
  /** 真人 */
  human: VirtualHumanDto;
  /** 图片，按顺序 */
  items: HumanPickItem[];
};

/** 不可用图片在卡片上标的原因 */
const PICK_REASON: Record<FilingStatus, string | null> = {
  active: null,
  pending: "备案中",
  failed: "备案失败",
};

/**
 * 资产库弹框的「真人库」来源：按真人分组列出图片，只有备案可用的能选，其余标出原因（不隐藏，让用户知道还在审核）。
 * 素材已删除的图片不列；没有可列图片的真人也不列。
 * @param humans 全部真人
 * @param q 搜索词，按真人名称匹配
 * @returns 分组
 */
export function humanPickGroups(humans: VirtualHumanDto[], q: string): HumanPickGroup[] {
  const keyword = q.trim().toLowerCase();
  const groups: HumanPickGroup[] = [];
  for (const human of humans) {
    if (keyword && !human.name.toLowerCase().includes(keyword)) continue;
    const items = human.images.flatMap((img) =>
      img.asset ? [{ imageId: img.id, asset: img.asset, reason: PICK_REASON[img.status] }] : [],
    );
    if (items.length > 0) groups.push({ human, items });
  }
  return groups;
}

/**
 * 短剧资产卡能加入真人库的形象图：只有已生成（或已放进）形象图的角色卡才有；
 * 还没生成形象、上传中、生成中、失败的卡，以及不是角色的资产都没有。
 * @param item 短剧资产
 * @returns 形象图素材（只有 id / url / 文件名有意义，文件名取角色名，作为入库时的默认名称）；没有返回 null
 */
export function enrollTarget(item: AssetItem): AssetDto | null {
  const { data } = item;
  if (item.type !== "character" || item.status !== "done") return null;
  if (!data.assetId || !data.src || data.mediaType === "video") return null;
  return {
    id: data.assetId,
    url: data.src,
    kind: "image",
    mimeType: "",
    byteSize: 0,
    width: null,
    height: null,
    durationMs: null,
    fileName: item.name,
  };
}

/**
 * 批量加入时选图弹窗关闭该做什么。
 * AssetPickerDialog 点「下一步」会先调 onConfirm 再调 onOpenChange(false)，两个回调在同一次点击里；
 * 不区分就会把刚填好的第二步数据清掉、外层 open 也被设成 false，表现成点了没反应。
 * @param confirmed 这次关闭是不是因为刚刚确认选图
 * @returns advance 进第二步（别动 items）；dismiss 整体关掉
 */
export function pickerCloseAction(confirmed: boolean): "advance" | "dismiss" {
  return confirmed ? "advance" : "dismiss";
}
