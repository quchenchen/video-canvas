import type { GallerySlot } from "@/api/gallery/type";

/**
 * 一个筛选维度。
 * 三个库的维度、顺序、联动关系各不相同（服装 4 维、姿势 3 维、人像 3 维），
 * 所以筛选条按这份配置渲染，而不是写三套组件
 * （见 docs/design/人物捏合/参考图浏览台.md §5.3）。
 */
export type FilterDim = {
  /** 对应 GalleryItem 上的字段；`tag` 是特殊值，筛 tags 数组 */
  key: "cat1" | "cat2" | "source" | "alt" | "angle" | "tag";
  label: string;
  /** chips 横向药丸 / select 下拉 / tags 可折叠标签 */
  type: "chips" | "select" | "tags";
  /** tags 维度默认露出几个，其余折进「展开」 */
  maxVisible?: number;
};

/** 一个槽位的元信息：标题、筛选维度、有没有推荐位 / 分组视图 */
export type GallerySlotMeta = {
  slot: GallerySlot;
  /** 装填条上的名字 */
  label: string;
  /** 空状态 / 无障碍说明 */
  hint: string;
  filters: FilterDim[];
  /** 顶部「推荐」横排：人像的热门 + 精选只有 12 条，撑不起一个筛选维度，只做推荐位 */
  featured?: boolean;
  /** 分组视图：姿势同一编号有 10–20 个角度变体，不聚合就是 5 倍噪音 */
  grouped?: boolean;
};

/**
 * 服装：一级分类（现实 / 二次元）→ 来源 → 二级分类（24 种，横向滚）→ 标签（131 种，依赖二级分类）。
 * 来源与标签是服装独有维度——服装 55% 的缩略图来自第三方 CDN，卡片要标出处。
 */
const COSTUME: GallerySlotMeta = {
  slot: "costume",
  label: "服装",
  hint: "按季节、场景、风格挑整套穿搭",
  filters: [
    { key: "cat1", label: "一级分类", type: "chips" },
    { key: "source", label: "来源", type: "select" },
    { key: "cat2", label: "二级分类", type: "chips" },
    { key: "tag", label: "标签", type: "tags", maxVisible: 12 },
  ],
};

/**
 * 姿势：体系（4 种）→ 分类（26 种）→ 角度（5 种，与体系分类正交）。
 * 角度是均匀分布的正交维度，选完分类仍有 5 个角度，所以必须配 group 视图。
 */
const POSE: GallerySlotMeta = {
  slot: "pose",
  label: "姿势",
  hint: "按体系、动作、机位角度挑",
  filters: [
    { key: "cat1", label: "体系", type: "chips" },
    { key: "cat2", label: "分类", type: "chips" },
    { key: "angle", label: "角度", type: "chips" },
  ],
  grouped: true,
};

/**
 * 人像：分区（正脸参考 / 造型氛围）→ 发长（4 级）→ 发型（51 种，存在 alt 上）。
 * 「热门」只有 10 条、「精选」2 条，做不成筛选，只做顶部推荐位。
 */
const PORTRAIT: GallerySlotMeta = {
  slot: "portrait",
  label: "人像",
  hint: "按分区、发长、发型挑一张脸",
  filters: [
    { key: "cat1", label: "分区", type: "chips" },
    { key: "cat2", label: "发长", type: "chips" },
    { key: "alt", label: "发型", type: "select" },
  ],
  featured: true,
};

/** 槽位元信息；顺序即装填条顺序：先定脸，再定衣服，最后定姿势 */
export const GALLERY_SLOTS: Record<GallerySlot, GallerySlotMeta> = {
  portrait: PORTRAIT,
  costume: COSTUME,
  pose: POSE,
};

/** 装填条顺序 */
export const GALLERY_ORDER: GallerySlot[] = ["portrait", "costume", "pose"];

/** 每批渲染多少张，滚到底点「加载更多」（不做无限滚，避免千级 DOM） */
export const GALLERY_BATCH = 60;
