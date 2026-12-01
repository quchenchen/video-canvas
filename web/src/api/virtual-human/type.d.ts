import type { AssetDto, BackendAssetDto } from "@/api/asset/type";

/**
 * 真人图片的整体备案状态
 * - pending：已提交方舟，审核中
 * - active：至少一个渠道审核通过，生成走该渠道时以素材引用（asset://）传给模型
 * - failed：提交失败或审核未通过，可以重新提交
 */
export type FilingStatus = "pending" | "active" | "failed";

/**
 * 单个渠道上的备案状态：多一个 none，表示图片还没提交到这个渠道（比如管理员后来才启用的 BytePlus）
 */
export type ChannelFilingState = FilingStatus | "none";

/** 后端真人图片在一个渠道上的备案 */
export interface BackendVirtualHumanFilingDto {
  /** 备案渠道 key */
  channel_key: string;
  /** 渠道显示名，渠道已删除时为空串 */
  channel_name: string;
  /** 站点：cn-beijing / ap-southeast-1 */
  site: string;
  /** 站点短标签：方舟 / BytePlus */
  site_label: string;
  /** 这个渠道上的备案状态 */
  status: FilingStatus;
  /** 这个渠道上的失败原因 */
  error: string;
}

/** 后端可备案的渠道 */
export interface BackendFilingChannelDto {
  /** 渠道 key */
  key: string;
  /** 渠道显示名 */
  name: string;
  /** 站点：cn-beijing / ap-southeast-1 */
  site: string;
  /** 站点短标签：方舟 / BytePlus */
  site_label: string;
}

/** 后端真人图片（snake_case） */
export interface BackendVirtualHumanImageDto {
  /** 图片 ID（十六进制串） */
  id: string;
  /** 素材；素材已被删除时为 null */
  asset: BackendAssetDto | null;
  /** 整体状态 */
  status: FilingStatus;
  /** 失败原因（取第一条失败的） */
  error: string;
  /** 各渠道的备案记录；还没提交的渠道不在里面 */
  filings: BackendVirtualHumanFilingDto[] | null;
}

/** 后端真人（snake_case） */
export interface BackendVirtualHumanDto {
  /** 真人 ID（十六进制串） */
  id: string;
  /** 名称，1–30 字 */
  name: string;
  /** 整体状态：有一张可用就是 active，否则有审核中的是 pending，否则 failed */
  status: FilingStatus;
  /** 图片，第一张是封面 */
  images: BackendVirtualHumanImageDto[] | null;
  /** 创建时间（ISO） */
  created_at: string;
}

/** 后端真人列表 */
export interface BackendVirtualHumanListDto {
  /** 全部真人，新建的在前 */
  items: BackendVirtualHumanDto[] | null;
  /** 是否至少有一个渠道配好了虚拟人像库 */
  filing_ready: boolean;
  /** 当前可备案的渠道 */
  channels: BackendFilingChannelDto[] | null;
}

/** 后端批量加入的失败项 */
export interface BackendBatchEnrollFailureDto {
  asset_id: number;
  name: string;
  message: string;
}

/** 后端批量加入结果 */
export interface BackendBatchEnrollResultDto {
  items: BackendVirtualHumanDto[] | null;
  failed: BackendBatchEnrollFailureDto[] | null;
}

/** 后端引用位置 */
export interface BackendVirtualHumanRefDto {
  /** 被使用的图片 ID */
  image_id: string;
  /** 所在画布 ID */
  canvas_id: string;
  /** 画布标题 */
  canvas_title: string;
  /** 角色卡节点 id */
  node_id: string;
  /** 角色名 */
  node_name: string;
}

/** 前端使用的一个渠道上的备案 */
export interface VirtualHumanFilingDto {
  /** 备案渠道 key */
  channelKey: string;
  /** 渠道显示名，渠道已删除时为空串 */
  channelName: string;
  /** 站点：cn-beijing / ap-southeast-1 */
  site: string;
  /** 站点短标签：方舟 / BytePlus */
  siteLabel: string;
  /** 这个渠道上的备案状态 */
  status: FilingStatus;
  /** 这个渠道上的失败原因 */
  error: string;
}

/** 前端使用的可备案渠道 */
export interface FilingChannelDto {
  key: string;
  name: string;
  site: string;
  siteLabel: string;
}

/** 前端使用的真人图片 */
export interface VirtualHumanImageDto {
  /** 图片 ID（十六进制串），补交、移除、设封面都用它 */
  id: string;
  /** 素材；素材已被删除时为 null */
  asset: AssetDto | null;
  /** 整体状态 */
  status: FilingStatus;
  /** 失败原因（取第一条失败的） */
  error: string;
  /** 各渠道的备案记录 */
  filings: VirtualHumanFilingDto[];
}

/** 前端使用的真人 */
export interface VirtualHumanDto {
  /** 真人 ID（十六进制串） */
  id: string;
  /** 名称，1–30 字 */
  name: string;
  /** 整体状态 */
  status: FilingStatus;
  /** 图片，第一张是封面 */
  images: VirtualHumanImageDto[];
  /** 创建时间（ISO） */
  createdAt: string;
}

/** 前端使用的真人列表 */
export interface VirtualHumanListDto {
  /** 全部真人，新建的在前 */
  items: VirtualHumanDto[];
  /** 是否至少有一个渠道配好了虚拟人像库；false 时不能加入新图片 */
  filingReady: boolean;
  /** 当前可备案的渠道 */
  channels: FilingChannelDto[];
}

/** 前端使用的批量加入失败项 */
export interface BatchEnrollFailureDto {
  assetId: string;
  name: string;
  message: string;
}

/** 前端使用的批量加入结果 */
export interface BatchEnrollResultDto {
  items: VirtualHumanDto[];
  failed: BatchEnrollFailureDto[];
}

/** 真人图片被角色卡使用的一处 */
export interface VirtualHumanRefDto {
  /** 被使用的图片 ID */
  imageId: string;
  /** 所在画布 ID */
  canvasId: string;
  /** 画布标题 */
  canvasTitle: string;
  /** 角色卡节点 id */
  nodeId: string;
  /** 角色名 */
  nodeName: string;
}
