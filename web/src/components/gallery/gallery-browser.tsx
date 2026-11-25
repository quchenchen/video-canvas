import { useCallback, useMemo, useState } from "react";
import { Check, ImageOff, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { materializeGalleryItem } from "@/api/gallery";
import type { GalleryItem, GallerySlot } from "@/api/gallery/type";
import { GalleryFilterBar } from "@/components/gallery/filter-bar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GALLERY_BATCH, GALLERY_ORDER, GALLERY_SLOTS } from "@/constants/gallery/filters";
import { useGallery } from "@/hooks/use-gallery";
import { cn } from "@/lib/utils";
import {
  applyFilters,
  groupItems,
  type GalleryFilterState,
  type GalleryGroup,
} from "@/utils/gallery/filter";

/** 装填条上显示的一个已选项（本次新选的，或节点原有的） */
export type GalleryPickView = { name: string; thumb: string };

/** 本次在浏览台里选中的内置图：条目 + 已转存出来的素材 id */
export type GalleryPickedItem = { item: GalleryItem; assetId: string };

/** 确认时只回传本次新选的槽位；没动的槽位不要覆盖节点原有的选择 */
export type GalleryConfirmPayload = Partial<Record<GallerySlot, GalleryPickedItem>>;

/** materialize 结果按「槽位:素材 id」缓存：同一次打开里重复点同一张不会再转存一次 */
const assetCache = new Map<string, string>();

/** 空筛选状态：必须用稳定引用，否则每次渲染都换新对象会让下游 useMemo 全部失效 */
const NO_FILTERS: GalleryFilterState = {};

/**
 * 参考图浏览台：三库 6,162 条资源的挑选入口
 * （设计见 docs/design/人物捏合/参考图浏览台.md）。
 *
 * 形态刻意做成全屏台而不是小弹窗：服装 4 个筛选维度 + 6 列网格在 1,088px 弹窗里
 * 只剩 400px 高的浏览区，用户只能靠反复搜索。
 * 三槽位在同一个台内连续装填：点装填条换库、选一张自动跳下一个空槽，
 * 每个槽位各自保留筛选状态与滚动位置，不会因为切槽位被重置。
 */
export function GalleryBrowser({
  open,
  onOpenChange,
  initialSlot,
  initialPicks,
  onConfirm,
  onPickFromLibrary,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 打开时定位到哪个槽位（点哪个格子进来的） */
  initialSlot?: GallerySlot;
  /** 节点上三个槽位当前已选的图，用于装填条回显 */
  initialPicks?: Partial<Record<GallerySlot, GalleryPickView | null>>;
  onConfirm: (payload: GalleryConfirmPayload) => void;
  /** 切到「我的资产库」（自传图）：内置库之外仍要能用自己的图 */
  onPickFromLibrary?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "bg-chrome ring-chrome-border flex flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-2xl backdrop-blur-2xl backdrop-saturate-150 [corner-shape:squircle]",
          "sm:h-[min(880px,calc(100dvh-80px))] sm:w-[min(1400px,calc(100vw-80px))] sm:max-w-none",
          "max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none",
        )}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">挑参考图</DialogTitle>
        <DialogDescription className="sr-only">
          从人像、服装、姿势三个内置库里挑参考图，选好后回到画布
        </DialogDescription>
        {/* 内容随弹框挂载：每次打开都从初始状态开始，关掉即丢弃未确认的选择 */}
        <BrowserBody
          initialSlot={initialSlot}
          initialPicks={initialPicks}
          onConfirm={(payload) => {
            onConfirm(payload);
            onOpenChange(false);
          }}
          onClose={() => onOpenChange(false)}
          onPickFromLibrary={onPickFromLibrary}
        />
      </DialogContent>
    </Dialog>
  );
}

function BrowserBody({
  initialSlot,
  initialPicks,
  onConfirm,
  onClose,
  onPickFromLibrary,
}: {
  initialSlot?: GallerySlot;
  initialPicks?: Partial<Record<GallerySlot, GalleryPickView | null>>;
  onConfirm: (payload: GalleryConfirmPayload) => void;
  onClose: () => void;
  onPickFromLibrary?: () => void;
}) {
  const [active, setActive] = useState<GallerySlot>(initialSlot ?? GALLERY_ORDER[0]);
  const [picks, setPicks] = useState<Partial<Record<GallerySlot, GalleryPickedItem>>>({});
  const [filters, setFilters] = useState<Record<string, GalleryFilterState>>({});
  const [shown, setShown] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [groupMode, setGroupMode] = useState<"group" | "single">("group");

  const meta = GALLERY_SLOTS[active];
  const filterState = filters[active] ?? NO_FILTERS;
  const { data, loading, error, reload } = useGallery(active);

  /** 装填条上能看到的一切选择：本次新选的优先，其次是节点原有的 */
  const viewOf = (slot: GallerySlot): GalleryPickView | null => {
    const picked = picks[slot];
    if (picked) return { name: picked.item.name, thumb: picked.item.thumb };
    return initialPicks?.[slot] ?? null;
  };
  const filled = GALLERY_ORDER.filter((slot) => viewOf(slot) !== null).length;

  const filtered = useMemo(
    () => (data ? applyFilters(data.items, filterState, meta.filters) : []),
    [data, filterState, meta.filters],
  );

  /** 推荐位（只有人像）：热门 + 精选共 12 条，只在没加筛选时显示，免得和筛选结果混淆 */
  const featured = useMemo(() => {
    if (!meta.featured || !data) return [];
    const untouched = meta.filters.every((dim) => !(filterState[dim.key] ?? ""));
    if (!untouched || (filterState.q ?? "").trim() !== "") return [];
    return data.items.filter((item) => item.hot);
  }, [meta.featured, meta.filters, data, filterState]);

  const limit = shown[active] ?? GALLERY_BATCH;
  const groups = useMemo(
    () => (meta.grouped && groupMode === "group" ? groupItems(filtered) : []),
    [meta.grouped, groupMode, filtered],
  );
  const listLength = groups.length > 0 ? groups.length : filtered.length;

  const changeFilter = useCallback(
    (key: string, value: string) => {
      setFilters((prev) => ({
        ...prev,
        [active]: { ...(prev[active] ?? {}), [key]: value },
      }));
      // 换筛选条件后回到第一批，避免停在一大片空白下面
      setShown((prev) => ({ ...prev, [active]: GALLERY_BATCH }));
    },
    [active],
  );

  /**
   * 选中一张内置图：先转存成素材拿 assetId（参考图只认数字 id），再写进当前槽位，
   * 然后自动跳到下一个空槽——这是「人像→服装→姿势」一条流水线不被打断的关键。
   */
  const pickItem = useCallback(
    async (item: GalleryItem) => {
      const slot = active;
      if (picks[slot]?.item.id === item.id) {
        setPicks((prev) => ({ ...prev, [slot]: undefined }));
        return;
      }
      const cacheKey = `${slot}:${item.id}`;
      let assetId = assetCache.get(cacheKey);
      if (!assetId) {
        setBusy(cacheKey);
        try {
          const asset = await materializeGalleryItem(slot, item.id);
          assetId = asset.id;
          assetCache.set(cacheKey, assetId);
        } catch (cause) {
          toast.error(cause instanceof Error ? cause.message : "这张图转存失败，换一张试试");
          return;
        } finally {
          setBusy(null);
        }
      }
      const next: Partial<Record<GallerySlot, GalleryPickedItem>> = {
        ...picks,
        [slot]: { item, assetId },
      };
      setPicks(next);
      const gap = GALLERY_ORDER.find((candidate) => !next[candidate] && !initialPicks?.[candidate]);
      if (gap) setActive(gap);
    },
    [active, picks, initialPicks],
  );

  const clearSlot = (slot: GallerySlot) => {
    setPicks((prev) => ({ ...prev, [slot]: undefined }));
  };

  return (
    <>
      <header className="flex items-center gap-3 px-5 pt-4 pb-2">
        <h2 className="text-sm font-semibold">挑参考图</h2>
        <span className="text-muted-foreground text-xs">{meta.hint}</span>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-muted-foreground text-xs tabular-nums">已选 {filled}/3</span>
          {onPickFromLibrary && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onPickFromLibrary();
              }}
              className="bg-chrome-hover ring-chrome-border text-muted-foreground hover:text-foreground h-8 rounded-full px-3 text-[12px] ring-1"
            >
              我的资产库
            </button>
          )}
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="bg-chrome-hover ring-chrome-border text-muted-foreground hover:text-foreground grid size-8 place-items-center rounded-full ring-1"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      {/* 装填条：点格子换库，各槽位筛选状态独立保留 */}
      <div className="flex items-center gap-2 px-5 pb-2">
        {GALLERY_ORDER.map((slot) => {
          const view = viewOf(slot);
          const isActive = slot === active;
          return (
            <div
              key={slot}
              className={cn(
                "relative flex items-center gap-2 rounded-xl p-1.5 pr-2.5 ring-1 transition-colors",
                isActive
                  ? "bg-primary/10 ring-primary"
                  : "bg-chrome-hover ring-chrome-border hover:ring-foreground/20",
              )}
            >
              <button
                type="button"
                onClick={() => setActive(slot)}
                aria-pressed={isActive}
                className="flex items-center gap-2 outline-none"
              >
                <span className="bg-muted grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg">
                  {view ? (
                    <img src={view.thumb} alt={view.name} className="size-full object-cover" />
                  ) : (
                    <Plus className="text-muted-foreground size-4" />
                  )}
                </span>
                <span
                  className={cn(
                    "text-[12px] leading-none",
                    view ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {GALLERY_SLOTS[slot].label}
                </span>
              </button>
              {picks[slot] && (
                <button
                  type="button"
                  aria-label={`清除${GALLERY_SLOTS[slot].label}`}
                  onClick={() => clearSlot(slot)}
                  className="text-muted-foreground hover:text-foreground absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-black/60 text-white/80 hover:bg-black/85 hover:text-white"
                >
                  <X className="size-2.5" />
                </button>
              )}
            </div>
          );
        })}
        {meta.grouped && (
          <div className="ml-auto flex items-center gap-1 rounded-full bg-chrome-hover p-1 ring-1 ring-chrome-border">
            {(["group", "single"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setGroupMode(mode)}
                aria-pressed={groupMode === mode}
                className={cn(
                  "rounded-full px-2.5 py-1 text-[11px] leading-none transition-colors",
                  groupMode === mode
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "group" ? "按姿势分组" : "单张"}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="px-5 pb-2">
        <GalleryFilterBar
          dims={meta.filters}
          items={data?.items ?? []}
          state={filterState}
          onChange={changeFilter}
        />
      </div>

      {/* 网格：分批 60，滚到底点「加载更多」，不做无限滚（千级 DOM 会卡） */}
      <div className="nowheel min-h-0 flex-1 overflow-y-auto px-5 pb-4 [scrollbar-width:thin]">
        {loading && <GridSkeleton />}
        {error && !loading && (
          <div className="flex h-40 flex-col items-center justify-center gap-2">
            <span className="text-muted-foreground text-xs">{error}</span>
            <Button size="sm" variant="outline" onClick={reload}>
              重试
            </Button>
          </div>
        )}
        {!loading && !error && filtered.length === 0 && (
          <div className="text-muted-foreground flex h-40 flex-col items-center justify-center gap-2 text-xs">
            <ImageOff className="size-6" />
            没有符合条件的参考图，换个筛选或清空搜索
          </div>
        )}

        {!loading && !error && featured.length > 0 && (
          <section className="mb-4">
            <h3 className="text-muted-foreground mb-1.5 text-[11px]">推荐</h3>
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
              {featured.map((item) => (
                <div key={item.id} className="w-[68px] shrink-0">
                  <GalleryCard
                    item={item}
                    picked={picks[active]?.item.id === item.id}
                    busy={busy === `${active}:${item.id}`}
                    onPick={() => void pickItem(item)}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {!loading && !error && groups.length > 0 && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
            {groups.slice(0, limit).map((group) => (
              <GroupCard
                key={group.key}
                group={group}
                pickedId={picks[active]?.item.id}
                busyKey={busy}
                slot={active}
                onPick={pickItem}
              />
            ))}
          </div>
        )}

        {!loading && !error && groups.length === 0 && filtered.length > 0 && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
            {filtered.slice(0, limit).map((item) => (
              <GalleryCard
                key={item.id}
                item={item}
                picked={picks[active]?.item.id === item.id}
                busy={busy === `${active}:${item.id}`}
                onPick={() => void pickItem(item)}
              />
            ))}
          </div>
        )}

        {!loading && !error && listLength > limit && (
          <div className="mt-3 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setShown((prev) => ({
                  ...prev,
                  [active]: (prev[active] ?? GALLERY_BATCH) + GALLERY_BATCH,
                }))
              }
            >
              加载更多（剩余 {listLength - limit}）
            </Button>
          </div>
        )}
      </div>

      <footer className="flex items-center gap-3 border-t border-chrome-border px-5 py-3">
        <p className="text-muted-foreground min-w-0 flex-1 text-xs">
          {data ? (
            <>
              共 <span className="text-foreground tabular-nums">{data.total.toLocaleString()}</span>{" "}
              条
              {filtered.length !== data.total && (
                <>
                  ，当前筛选 <span className="text-foreground tabular-nums">{filtered.length}</span>{" "}
                  条
                </>
              )}
            </>
          ) : (
            "加载中…"
          )}
        </p>
        <Button
          className="h-9 rounded-full px-5"
          disabled={Object.keys(picks).length === 0}
          onClick={() => {
            const payload: GalleryConfirmPayload = {};
            for (const slot of GALLERY_ORDER) {
              const picked = picks[slot];
              if (picked) payload[slot] = picked;
            }
            onConfirm(payload);
          }}
        >
          完成
        </Button>
      </footer>
    </>
  );
}

/** 一张参考图：已选描边 + ✓，转存中盖一层进度 */
function GalleryCard({
  item,
  picked,
  busy,
  onPick,
}: {
  item: GalleryItem;
  picked: boolean;
  busy: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      title={item.name}
      className={cn(
        "group relative aspect-2/3 w-full overflow-hidden rounded-lg bg-muted outline-none transition",
        picked ? "ring-primary ring-2" : "hover:ring-foreground/25 hover:ring-1",
      )}
    >
      <img
        src={item.thumb}
        alt={item.name}
        loading="lazy"
        decoding="async"
        className="size-full object-cover transition duration-300 group-hover:scale-105"
      />
      <span className="absolute top-1 left-1 rounded bg-black/65 px-1 font-mono text-[9px] leading-4 text-white">
        {item.id}
      </span>
      {item.cat2 && (
        <span className="absolute top-1 right-1 max-w-[70%] truncate rounded bg-white/90 px-1 text-[9px] leading-4 font-medium text-zinc-900">
          {item.cat2}
        </span>
      )}
      {item.source !== "local" && (
        <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1 text-[9px] leading-4 text-white/80">
          {item.source}
        </span>
      )}
      {picked && (
        <span className="bg-primary/25 absolute inset-0 grid place-items-center">
          <span className="bg-primary grid size-6 place-items-center rounded-full">
            <Check className="size-3.5 text-primary-foreground" />
          </span>
        </span>
      )}
      {busy && (
        <span className="absolute inset-0 grid place-items-center bg-black/45">
          <Loader2 className="size-4 animate-spin text-white" />
        </span>
      )}
    </button>
  );
}

/**
 * 姿势的分组卡片：同一编号的 5 个角度并成一张卡，点开在卡内展开选角度。
 * 不聚合的话网格里每个姿势会重复 5 次（1439 条其实是 288 组）。
 */
function GroupCard({
  group,
  pickedId,
  busyKey,
  slot,
  onPick,
}: {
  group: GalleryGroup;
  pickedId?: string;
  busyKey: string | null;
  slot: GallerySlot;
  onPick: (item: GalleryItem) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const head = group.items[0];
  const picked = group.items.some((item) => item.id === pickedId);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={`${group.name}（${group.items.length} 个角度）`}
        className={cn(
          "group relative aspect-2/3 w-full overflow-hidden rounded-lg bg-muted outline-none transition",
          picked ? "ring-primary ring-2" : "hover:ring-foreground/25 hover:ring-1",
        )}
      >
        <img
          src={head.thumb}
          alt={group.name}
          loading="lazy"
          decoding="async"
          className="size-full object-cover transition duration-300 group-hover:scale-105"
        />
        <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1 text-[9px] leading-4 text-white">
          {group.items.length} 角度
        </span>
        {picked && (
          <span className="bg-primary/25 absolute inset-0 grid place-items-center">
            <span className="bg-primary grid size-6 place-items-center rounded-full">
              <Check className="size-3.5 text-primary-foreground" />
            </span>
          </span>
        )}
      </button>
      {open && (
        <div className="flex flex-wrap gap-1">
          {group.items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => void onPick(item)}
              title={`${item.name} · ${item.angle}`}
              className={cn(
                "relative size-10 overflow-hidden rounded bg-muted outline-none",
                pickedId === item.id
                  ? "ring-primary ring-2"
                  : "hover:ring-foreground/25 hover:ring-1",
              )}
            >
              <img
                src={item.thumb}
                alt={item.angle}
                loading="lazy"
                className="size-full object-cover"
              />
              <span className="absolute inset-x-0 bottom-0 bg-black/60 text-center text-[8px] leading-3 text-white">
                {item.angle}
              </span>
              {busyKey === `${slot}:${item.id}` && (
                <span className="absolute inset-0 grid place-items-center bg-black/45">
                  <Loader2 className="size-3 animate-spin text-white" />
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function GridSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
      {Array.from({ length: 18 }, (_, index) => (
        <div key={index} className="aspect-2/3 animate-pulse rounded-lg bg-muted" />
      ))}
    </div>
  );
}
