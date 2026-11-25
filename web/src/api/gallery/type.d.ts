/** 人物捏合的三库槽位；顺序即装填条顺序 */
export type GallerySlot = "portrait" | "costume" | "pose";

/**
 * 后端下发的原始条目：字段名是短名，为的是省体积（三库合计 6,162 条）。
 * 与 backend/internal/gallery.Item 的 json tag 一一对应。
 */
export type BackendGalleryItemDto = {
  id: string;
  n: string;
  c1?: string;
  c2?: string;
  tags?: string[] | null;
  t: string;
  /** 原图地址：转成生成参考图时用它（缩略图太小，拿去生成会糊） */
  o?: string;
  alt?: string;
  src?: string;
  nsfw?: boolean;
  hot?: boolean;
  angle?: string;
  group?: string;
};

/** 后端下发的整库索引 */
export type BackendGallerySlotDto = {
  slot: GallerySlot;
  total: number;
  revision: string;
  items: BackendGalleryItemDto[] | null;
};

/**
 * 前端用的条目：字段名还原成可读形式，并预先拼好缩略图绝对地址与检索串。
 * search 只算一次，筛选时直接 includes。
 */
export type GalleryItem = {
  id: string;
  name: string;
  /** 一级分类：服装的现实/二次元、姿势的体系、人像的分区 */
  cat1: string;
  /** 二级分类：服装的穿搭场景、姿势的分类、人像的发长 */
  cat2: string;
  tags: string[];
  /** 已拼好 CDN 基址的缩略图地址 */
  thumb: string;
  /** 已拼好 CDN 基址的原图地址（转存成生成参考图时后端用的是它） */
  full: string;
  /** 副名：服装的日文名、人像的发型名（人像的「发型」维度就筛它） */
  alt: string;
  /** 来源：local / shisei / charadb / gia-anime */
  source: string;
  nsfw: boolean;
  /** 推荐位（只有人像有，热门或精选） */
  hot: boolean;
  /** 角度（只有姿势有） */
  angle: string;
  /** 分组键「体系|姿势编号」（只有姿势有） */
  group: string;
  /** 检索串：名称 + 分类 + 标签 + 副名，小写 */
  search: string;
};

/** 整库索引 */
export type GallerySlotData = {
  slot: GallerySlot;
  total: number;
  /** 索引内容 hash；换了才需要重新拉 */
  revision: string;
  items: GalleryItem[];
};
