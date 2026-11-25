import type { GalleryItem } from "@/api/gallery/type";
import type { FilterDim } from "@/constants/gallery/filters";

/**
 * 筛选状态：维度 key → 选中的值。
 * 空串表示「全部」；`q` 是搜索词的约定键。
 * 每个槽位各持一份，切槽位时还原，选完三个再回来筛选条件还在。
 */
export type GalleryFilterState = Record<string, string>;

/** 读一条素材在某个维度上的取值；`tag` 是数组，由调用方单独处理 */
const valueOf = (item: GalleryItem, key: FilterDim["key"]): string => {
  switch (key) {
    case "cat1":
      return item.cat1;
    case "cat2":
      return item.cat2;
    case "source":
      return item.source;
    case "alt":
      return item.alt;
    case "angle":
      return item.angle;
    case "tag":
      return "";
  }
};

/** 搜索是否命中（检索串在 API 层已拼好并小写） */
const hitsQuery = (item: GalleryItem, q: string) => q === "" || item.search.includes(q);

/**
 * 一条素材是否满足除 skip 之外的全部维度 + 搜索词。
 * facet 计数要靠 skip 把「自己」排除掉，否则选中某个值后其它值的计数会全变 0。
 */
const matches = (
  item: GalleryItem,
  state: GalleryFilterState,
  dims: FilterDim[],
  q: string,
  skip?: FilterDim["key"],
) =>
  dims.every((dim) => {
    if (dim.key === skip) return true;
    const chosen = state[dim.key] ?? "";
    if (chosen === "") return true;
    if (dim.key === "tag") return item.tags.includes(chosen);
    return valueOf(item, dim.key) === chosen;
  }) && hitsQuery(item, q);

/** 归一化搜索词 */
const normalize = (value: string | undefined) => (value ?? "").trim().toLowerCase();

/**
 * 按当前筛选状态过滤。
 * @param items 整库索引
 * @param state 筛选状态
 * @param dims 该库的维度定义
 * @returns 命中的素材，保持原顺序
 */
export function applyFilters(
  items: GalleryItem[],
  state: GalleryFilterState,
  dims: FilterDim[],
): GalleryItem[] {
  const q = normalize(state.q);
  return items.filter((item) => matches(item, state, dims, q));
}

/**
 * 某个维度下每个取值还剩多少条（facet 计数）。
 * 统计的是「其它维度都已生效」的子集，所以选中一个值后，其它值显示的是再选它会有多少条。
 * @returns 取值 → 条数
 */
export function facetCounts(
  items: GalleryItem[],
  state: GalleryFilterState,
  dims: FilterDim[],
  key: FilterDim["key"],
): Map<string, number> {
  const q = normalize(state.q);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!matches(item, state, dims, q, key)) continue;
    const value = valueOf(item, key);
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/**
 * 标签维度的可选项：只列「其它维度已生效」的子集里出现过的标签，按条数降序。
 * 这是可用性的关键——131 个标签必须随二级分类收窄，不能一次全铺。
 */
export function tagOptions(
  items: GalleryItem[],
  state: GalleryFilterState,
  dims: FilterDim[],
): { value: string; count: number }[] {
  const q = normalize(state.q);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!matches(item, state, dims, q, "tag")) continue;
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-Hans-CN"));
}

/** 一组同姿势不同角度的素材 */
export type GalleryGroup = { key: string; name: string; items: GalleryItem[] };

/**
 * 按分组键聚合（姿态分组视图用）：同一体系同一编号的 5 个角度并到一组，
 * 组名取第一条的名称去掉角度后缀后的部分——数据里名称本身不含角度，直接用第一条的名称。
 * @param items 已过滤的素材
 * @returns 分组，保持首现顺序
 */
export function groupItems(items: GalleryItem[]): GalleryGroup[] {
  const map = new Map<string, GalleryGroup>();
  for (const item of items) {
    const key = item.group || item.id;
    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
      continue;
    }
    map.set(key, { key, name: item.name, items: [item] });
  }
  return [...map.values()];
}

/**
 * 下拉 / 药丸选项：由 facet 计数直接生成，带「全部」的总数。
 * @param counts facet 计数
 * @param total 全部条数（未筛选时的该维度总计，用于「全部」标签）
 * @returns 选项，按条数降序
 */
export function optionsFromCounts(
  counts: Map<string, number>,
): { value: string; label: string; count: number }[] {
  return [...counts.entries()]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-Hans-CN"));
}
