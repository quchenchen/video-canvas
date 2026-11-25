import { mapAsset } from "@/api/asset";
import type { AssetDto, BackendAssetDto } from "@/api/asset/type";
import service from "@/utils/requests/service";

import type {
  BackendGalleryItemDto,
  BackendGallerySlotDto,
  GalleryItem,
  GallerySlot,
  GallerySlotData,
} from "./type";

/**
 * 缩略图基址：索引里的本地缩略图是 `thumbs/...` 相对路径，拼到这里；
 * 第三方 CDN 外链（服装 1,760 张）是完整 https，原样用。
 * 部署时把参照仓库的 thumbs 目录挂到 web 的 /gallery/thumbs/ 即可，换对象存储只改这个环境变量。
 */
const CDN_BASE = (import.meta.env.VITE_GALLERY_CDN_BASE as string | undefined) ?? "/gallery/";

/** 缩略图地址：外链原样，相对路径拼基址 */
const resolveThumb = (path: string) =>
  /^https?:\/\//.test(path) ? path : `${CDN_BASE}${path.replace(/^\/+/, "")}`;

/** 检索串：名称 + 一级二级分类 + 标签 + 副名，提前拼好只算一次 */
const buildSearch = (parts: (string | string[])[]) =>
  parts.flat().filter(Boolean).join(" ").toLowerCase();

const mapItem = (raw: BackendGalleryItemDto): GalleryItem => {
  const name = raw.n ?? "";
  const cat1 = raw.c1 ?? "";
  const cat2 = raw.c2 ?? "";
  const tags = raw.tags ?? [];
  const alt = raw.alt ?? "";
  return {
    id: raw.id,
    name,
    cat1,
    cat2,
    tags,
    thumb: resolveThumb(raw.t ?? ""),
    full: resolveThumb(raw.o ?? raw.t ?? ""),
    alt,
    source: raw.src ?? "",
    nsfw: raw.nsfw === true,
    hot: raw.hot === true,
    angle: raw.angle ?? "",
    group: raw.group ?? "",
    search: buildSearch([name, cat1, cat2, tags, alt]),
  };
};

/**
 * 取一个库的全量索引（一次下发，筛选与搜索都在前端内存里做）。
 * @param slot 槽位：portrait / costume / pose
 * @returns 整库索引
 */
export const getGallerySlot = async (slot: GallerySlot): Promise<GallerySlotData> => {
  const response = await service.get<BackendGallerySlotDto>(`/character-gallery/${slot}`);
  return {
    slot: response.slot ?? slot,
    total: response.total ?? 0,
    revision: response.revision ?? "",
    items: (response.items ?? []).map(mapItem),
  };
};

/**
 * 把一条内置参考图转成当前用户的素材，拿回 assetId。
 *
 * 生成链路的参考图只认数字素材 id，内置库的图没有 assetId，不转存就进不了 params.images；
 * 转存走的是后端正常上传链路，所以产物是普通素材，能进参考图、能存角色卡、能进生成历史。
 * @param slot 槽位
 * @param id 内置素材 id
 * @returns 转存后的素材（含 assetId 与稳定访问地址）
 */
export const materializeGalleryItem = async (slot: GallerySlot, id: string): Promise<AssetDto> => {
  const response = await service.post<BackendAssetDto>(
    `/character-gallery/${slot}/${encodeURIComponent(id)}/materialize`,
  );
  return mapAsset(response);
};
