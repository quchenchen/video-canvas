import { useMemo, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";

import type { GalleryItem } from "@/api/gallery/type";
import { cn } from "@/lib/utils";
import type { FilterDim } from "@/constants/gallery/filters";
import {
  facetCounts,
  optionsFromCounts,
  tagOptions,
  type GalleryFilterState,
} from "@/utils/gallery/filter";

/** 筛选条：按该库的维度定义渲染，计数由当前子集现算（选完二级分类，标签自动收窄、计数跟着变） */
export function GalleryFilterBar({
  dims,
  items,
  state,
  onChange,
}: {
  dims: FilterDim[];
  items: GalleryItem[];
  state: GalleryFilterState;
  onChange: (key: string, value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {dims.map((dim) =>
        dim.type === "tags" ? (
          <TagRow
            key={dim.key}
            dims={dims}
            dim={dim}
            items={items}
            state={state}
            onChange={onChange}
          />
        ) : dim.type === "select" ? (
          <SelectRow
            key={dim.key}
            dims={dims}
            dim={dim}
            items={items}
            state={state}
            onChange={onChange}
          />
        ) : (
          <ChipsRow
            key={dim.key}
            dims={dims}
            dim={dim}
            items={items}
            state={state}
            onChange={onChange}
          />
        ),
      )}
      <SearchRow value={state.q ?? ""} onChange={(value) => onChange("q", value)} />
    </div>
  );
}

type RowProps = {
  /** 该库完整的维度定义：facet 计数要靠它「排除自己、保留其它维度」 */
  dims: FilterDim[];
  dim: FilterDim;
  items: GalleryItem[];
  state: GalleryFilterState;
  onChange: (key: string, value: string) => void;
};

/** 维度名，固定宽度让几行左对齐 */
function DimLabel({ children }: { children: string }) {
  return (
    <span className="text-muted-foreground w-14 shrink-0 pt-1 text-[11px] leading-none">
      {children}
    </span>
  );
}

/** 药丸：分类/角度这类取值不多的维度，一行横向滚动 */
function ChipsRow({ dims, dim, items, state, onChange }: RowProps) {
  const options = useMemo(
    () => optionsFromCounts(facetCounts(items, state, dims, dim.key)),
    [items, state, dims, dim.key],
  );
  const active = state[dim.key] ?? "";
  const total = options.reduce((sum, option) => sum + option.count, 0);
  return (
    <div className="flex items-start gap-2">
      <DimLabel>{dim.label}</DimLabel>
      <div className="nowheel flex flex-1 gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
        <Chip selected={active === ""} onClick={() => onChange(dim.key, "")}>
          全部
          <span className="ml-1 opacity-60 tabular-nums">{total}</span>
        </Chip>
        {options.map((option) => (
          <Chip
            key={option.value}
            selected={active === option.value}
            onClick={() => onChange(dim.key, option.value)}
          >
            {option.label}
            <span className="ml-1 opacity-60 tabular-nums">{option.count}</span>
          </Chip>
        ))}
      </div>
    </div>
  );
}

/** 下拉：发型 51 种、来源 4 种这类放不进药丸的维度用原生 select（在弹层里最稳） */
function SelectRow({ dims, dim, items, state, onChange }: RowProps) {
  const options = useMemo(
    () => optionsFromCounts(facetCounts(items, state, dims, dim.key)),
    [items, state, dims, dim.key],
  );
  return (
    <div className="flex items-center gap-2">
      <DimLabel>{dim.label}</DimLabel>
      <div className="relative">
        <select
          aria-label={dim.label}
          value={state[dim.key] ?? ""}
          onChange={(event) => onChange(dim.key, event.target.value)}
          className="bg-muted text-foreground focus-visible:ring-ring/60 h-7 appearance-none rounded-full pr-7 pl-3 text-[12px] outline-none focus-visible:ring-2"
        >
          <option value="">全部</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}（{option.count}）
            </option>
          ))}
        </select>
        <ChevronDown className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 size-3 -translate-y-1/2" />
      </div>
    </div>
  );
}

/** 标签：131 个不能让用户翻，默认只露前 N 个，其余折叠 */
function TagRow({ dims, dim, items, state, onChange }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const options = useMemo(() => tagOptions(items, state, dims), [items, state, dims]);
  const active = state[dim.key] ?? "";
  const max = dim.maxVisible ?? 12;
  const visible = expanded ? options : options.slice(0, max);
  const hidden = options.length - visible.length;
  return (
    <div className="flex items-start gap-2">
      <DimLabel>{dim.label}</DimLabel>
      <div className="flex flex-1 flex-wrap items-center gap-1.5">
        <Chip selected={active === ""} onClick={() => onChange(dim.key, "")}>
          全部
        </Chip>
        {visible.map((option) => (
          <Chip
            key={option.value}
            selected={active === option.value}
            onClick={() => onChange(dim.key, option.value)}
          >
            {option.value}
            <span className="ml-1 opacity-60 tabular-nums">{option.count}</span>
          </Chip>
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="text-muted-foreground hover:text-foreground px-1 text-[11px] underline-offset-2 hover:underline"
          >
            展开 +{hidden}
          </button>
        )}
        {expanded && options.length > max && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="text-muted-foreground hover:text-foreground px-1 text-[11px] underline-offset-2 hover:underline"
          >
            收起
          </button>
        )}
      </div>
    </div>
  );
}

/** 搜索：命中名称 / 分类 / 标签 / 副名（检索串已在 API 层拼好） */
function SearchRow({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <DimLabel>搜索</DimLabel>
      <div className="bg-muted focus-within:ring-ring/60 flex h-8 flex-1 items-center gap-2 rounded-full px-3 focus-within:ring-2">
        <Search className="text-muted-foreground size-3.5 shrink-0" />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="名称 / 分类 / 标签 / 关键词"
          className="placeholder:text-muted-foreground/70 min-w-0 flex-1 bg-transparent text-[12px] outline-none"
        />
        {value && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => onChange("")}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-full px-2.5 py-1 text-[11px] leading-none whitespace-nowrap transition-colors",
        selected
          ? "bg-primary text-primary-foreground"
          : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
