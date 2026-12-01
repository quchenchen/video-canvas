import { mapAsset } from "@/api/asset";
import service from "@/utils/requests/service";
import type {
  BackendBatchEnrollResultDto,
  BackendFilingChannelDto,
  BackendVirtualHumanDto,
  BackendVirtualHumanFilingDto,
  BackendVirtualHumanListDto,
  BackendVirtualHumanRefDto,
  BatchEnrollResultDto,
  FilingChannelDto,
  VirtualHumanDto,
  VirtualHumanFilingDto,
  VirtualHumanListDto,
  VirtualHumanRefDto,
} from "./type";

/** 真人名称最多多少个字，和后端一致 */
export const VIRTUAL_HUMAN_NAME_MAX = 30;
/** 每个真人最多几张图，和角色卡一致（1 张主图 + 4 张补充图） */
export const VIRTUAL_HUMAN_MAX_IMAGES = 5;
/** 一次批量加入最多几张图，和后端一致 */
export const VIRTUAL_HUMAN_BATCH_MAX = 20;

const mapFiling = (raw: BackendVirtualHumanFilingDto): VirtualHumanFilingDto => ({
  channelKey: raw.channel_key,
  channelName: raw.channel_name ?? "",
  site: raw.site ?? "",
  siteLabel: raw.site_label || "方舟",
  status: raw.status,
  error: raw.error ?? "",
});

const mapChannel = (raw: BackendFilingChannelDto): FilingChannelDto => ({
  key: raw.key,
  name: raw.name,
  site: raw.site,
  siteLabel: raw.site_label || "方舟",
});

const mapHuman = (raw: BackendVirtualHumanDto): VirtualHumanDto => ({
  id: raw.id,
  name: raw.name,
  status: raw.status,
  images: (raw.images ?? []).map((img) => ({
    id: img.id,
    asset: img.asset ? mapAsset(img.asset) : null,
    status: img.status,
    error: img.error ?? "",
    filings: (img.filings ?? []).map(mapFiling),
  })),
  createdAt: raw.created_at,
});

/**
 * 获取当前用户的全部真人（不分页）、可备案的渠道
 * @param refresh 为 true 时后端先向方舟刷新审核中的图片（同一用户 3 秒一次），页面轮询时传
 * @returns 真人列表、是否有渠道可用、可备案渠道
 */
export const listVirtualHumans = async (refresh = false): Promise<VirtualHumanListDto> => {
  const response = await service.get<BackendVirtualHumanListDto>(
    "/virtual-humans",
    refresh ? { refresh: 1 } : undefined,
  );
  return {
    items: (response.items ?? []).map(mapHuman),
    filingReady: response.filing_ready === true,
    channels: (response.channels ?? []).map(mapChannel),
  };
};

/**
 * 用个人资产库里的一张图片新建真人，并提交备案
 * @param name 名称，调用方先做 1–30 字校验
 * @param assetId 图片的素材 ID
 * @param channels 只备案到这些渠道；不传为全部启用渠道
 * @returns 新真人；某个渠道提交失败时该渠道为 failed，可以重新提交
 */
export const createVirtualHuman = async (
  name: string,
  assetId: string,
  channels?: string[],
): Promise<VirtualHumanDto> =>
  mapHuman(
    await service.post<BackendVirtualHumanDto>("/virtual-humans", {
      name,
      asset_id: Number(assetId),
      ...(channels ? { channels } : {}),
    }),
  );

/**
 * 批量把图片加入真人库：每张图新建一个真人（名称留空取文件名），并提交到指定渠道备案
 * @param items 素材与名称，最多 20 张
 * @param channels 只备案到这些渠道；不传为全部启用渠道
 * @returns 成功的真人与失败的图片
 */
export const batchCreateVirtualHumans = async (
  items: { assetId: string; name: string }[],
  channels?: string[],
): Promise<BatchEnrollResultDto> => {
  const response = await service.post<BackendBatchEnrollResultDto>("/virtual-humans/batch", {
    items: items.map((item) => ({ asset_id: Number(item.assetId), name: item.name })),
    ...(channels ? { channels } : {}),
  });
  return {
    items: (response.items ?? []).map(mapHuman),
    failed: (response.failed ?? []).map((f) => ({
      assetId: String(f.asset_id),
      name: f.name,
      message: f.message,
    })),
  };
};

/**
 * 修改真人名称（只改本地，不影响方舟侧已备案的素材）
 * @param id 真人 ID
 * @param name 新名称
 * @returns 改名后的真人
 */
export const renameVirtualHuman = async (id: string, name: string): Promise<VirtualHumanDto> =>
  mapHuman(await service.patch<BackendVirtualHumanDto>(`/virtual-humans/${id}`, { name }));

/**
 * 移除真人和它的全部图片，各渠道的素材一起删除（不可恢复）；图片被角色卡使用时后端拒绝
 * @param id 真人 ID
 */
export const removeVirtualHuman = async (id: string): Promise<void> => {
  await service.delete(`/virtual-humans/${id}`);
};

/**
 * 查询真人的图片被哪些角色卡使用（主图或补充图）
 * @param id 真人 ID
 * @returns 引用位置
 */
export const listVirtualHumanRefs = async (id: string): Promise<VirtualHumanRefDto[]> => {
  const response = await service.get<{ items: BackendVirtualHumanRefDto[] | null }>(
    `/virtual-humans/${id}/references`,
  );
  return (response.items ?? []).map((r) => ({
    imageId: r.image_id,
    canvasId: r.canvas_id,
    canvasTitle: r.canvas_title,
    nodeId: r.node_id,
    nodeName: r.node_name,
  }));
};

/**
 * 给真人加一张图片并提交备案
 * @param id 真人 ID
 * @param assetId 图片的素材 ID
 * @param channels 只备案到这些渠道；不传为全部启用渠道
 * @returns 更新后的真人
 */
export const addVirtualHumanImage = async (
  id: string,
  assetId: string,
  channels?: string[],
): Promise<VirtualHumanDto> =>
  mapHuman(
    await service.post<BackendVirtualHumanDto>(`/virtual-humans/${id}/images`, {
      asset_id: Number(assetId),
      ...(channels ? { channels } : {}),
    }),
  );

/**
 * 把一张图片设为封面（排到第一张）
 * @param id 真人 ID
 * @param imageId 图片 ID
 * @returns 更新后的真人
 */
export const setVirtualHumanCover = async (id: string, imageId: string): Promise<VirtualHumanDto> =>
  mapHuman(
    await service.put<BackendVirtualHumanDto>(`/virtual-humans/${id}/cover`, { image_id: imageId }),
  );

/**
 * 补交 / 重试一张图片的备案：只处理指定渠道上还没备案或失败的，已可用、审核中的跳过
 * @param imageId 图片 ID
 * @param channelKey 渠道 key；不传为全部启用渠道
 * @returns 更新后的真人
 */
export const submitVirtualHumanImageFilings = async (
  imageId: string,
  channelKey?: string,
): Promise<VirtualHumanDto> =>
  mapHuman(
    await service.post<BackendVirtualHumanDto>(`/virtual-human-images/${imageId}/filings`, {
      ...(channelKey ? { channel_key: channelKey } : {}),
    }),
  );

/**
 * 给一个真人的全部图片补交 / 重试备案（新启用了渠道后把老图片补过去）
 * @param id 真人 ID
 * @param channelKey 渠道 key；不传为全部启用渠道
 * @returns 更新后的真人
 */
export const submitVirtualHumanFilings = async (
  id: string,
  channelKey?: string,
): Promise<VirtualHumanDto> =>
  mapHuman(
    await service.post<BackendVirtualHumanDto>(`/virtual-humans/${id}/filings`, {
      ...(channelKey ? { channel_key: channelKey } : {}),
    }),
  );

/**
 * 从真人里移除一张图片，各渠道的素材一起删除（不可恢复）；被角色卡使用、或是唯一一张时后端拒绝
 * @param imageId 图片 ID
 */
export const removeVirtualHumanImage = async (imageId: string): Promise<void> => {
  await service.delete(`/virtual-human-images/${imageId}`);
};
