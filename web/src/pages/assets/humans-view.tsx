import { useState } from "react";
import { motion } from "motion/react";
import { ListPlus, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";

import type { BatchEnrollResultDto, VirtualHumanDto } from "@/api/virtual-human/type";
import { submitVirtualHumanFilings } from "@/api/virtual-human";
import { AssetCover } from "@/components/assets/asset-card";
import { AssetGridSkeleton } from "@/components/assets/asset-grid";
import { AssetsToolbar } from "@/components/assets/assets-toolbar";
import { EmptyMark } from "@/components/home/empty-mark";
import { Segmented } from "@/components/home/segmented";
import { Button } from "@/components/ui/button";
import { BatchEnrollDialog } from "@/components/virtual-human/batch-enroll-dialog";
import { FilingChannelDots, FilingStatus } from "@/components/virtual-human/filing-status";
import { HumanDetailDialog } from "@/components/virtual-human/human-detail-dialog";
import { useVirtualHumans } from "@/hooks/use-virtual-humans";
import { TAP_CARD } from "@/lib/motion";
import {
  CHANNEL_FILING_LABEL,
  channelTitle,
  filterHumans,
  humanChannelState,
  humanCounts,
  pendingFilingImages,
  readyImages,
  type HumanFilter,
} from "@/utils/virtual-human/virtual-human";

/** 筛选标签 */
const FILTERS: { value: HumanFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "可用" },
  { value: "pending", label: "备案中" },
  { value: "failed", label: "失败" },
];

/**
 * 资产页「真人库」：在个人资产库里加入的真人，每张图片在每个启用渠道（方舟 / BytePlus）分别备案。
 * 按整体状态筛选；有图片审核中时自动轮询结果。点卡片打开详情改名、加图、按渠道补交、移除。
 * 支持批量加入（从资产库一次选多张，每张一个真人）和批量补交未完成备案。
 * 加入真人库也可以从「个人资产库」的图片菜单进入，以及那边的「批量加入」。
 */
export function HumansView() {
  const { humans, filingReady, channels, loading, error, reload, upsert, drop } =
    useVirtualHumans(true);
  const [filter, setFilter] = useState<HumanFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [batching, setBatching] = useState(false);
  const [submittingAll, setSubmittingAll] = useState(false);

  const list = humans ?? [];
  const counts = humanCounts(list);
  const shown = filterHumans(list, filter);
  const opened = list.find((h) => h.id === openId) ?? null;
  const pending = pendingFilingImages(list, channels);
  const needSubmit = list.filter((h) => pendingFilingImages([h], channels) > 0);

  /** 批量补交：逐个真人提交缺失 / 失败的渠道，单个人失败不影响后面的 */
  const submitAll = async () => {
    setSubmittingAll(true);
    let ok = 0;
    for (const human of needSubmit) {
      try {
        upsert(await submitVirtualHumanFilings(human.id));
        ok += 1;
      } catch {
        // 单个人失败由请求层提示，继续处理其余
      }
    }
    setSubmittingAll(false);
    if (ok > 0) toast.success(`已补交 ${ok} 个真人的备案`);
  };

  const onBatchDone = (result: BatchEnrollResultDto) => {
    for (const human of result.items) upsert(human);
    const failed = result.failed.length;
    if (result.items.length > 0) {
      toast.success(
        failed > 0
          ? `已加入 ${result.items.length} 个真人，${failed} 张没加入：${result.failed[0]?.message ?? ""}`
          : `已加入 ${result.items.length} 个真人，正在备案`,
      );
    } else if (failed > 0) {
      toast.error(result.failed[0]?.message ?? "批量加入失败");
    }
  };

  return (
    <div className="relative min-h-[60vh]">
      <AssetsToolbar className="mt-6 mb-7">
        <h2 className="flex h-9 items-center pr-2 pl-3 text-[15px] font-semibold">真人库</h2>
        <div className="ml-auto flex items-center gap-1">
          {filingReady && (
            <Button variant="outline" size="sm" onClick={() => setBatching(true)}>
              <ListPlus />
              批量加入
            </Button>
          )}
          {pending > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={submittingAll}
              onClick={() => void submitAll()}
            >
              {submittingAll ? <Loader2 className="animate-spin" /> : <RotateCw />}
              补交未完成（{pending}）
            </Button>
          )}
          <Segmented<HumanFilter>
            label="按状态筛选"
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((f) => ({
              value: f.value,
              label: `${f.label} ${counts[f.value]}`,
            }))}
          />
        </div>
      </AssetsToolbar>

      {loading ? (
        <AssetGridSkeleton />
      ) : error ? (
        <EmptyMark
          title="加载失败"
          hint={
            <Button variant="outline" size="sm" onClick={reload}>
              重试
            </Button>
          }
        />
      ) : list.length === 0 ? (
        <EmptyMark title={filingReady ? "还没有真人" : "管理员尚未配置虚拟人像库"} />
      ) : shown.length === 0 ? (
        <EmptyMark title="没有符合条件的真人" />
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] md:gap-4">
          {shown.map((human) => (
            <HumanCard
              key={human.id}
              human={human}
              channels={channels}
              onOpen={() => setOpenId(human.id)}
            />
          ))}
        </ul>
      )}

      <HumanDetailDialog
        human={opened}
        humans={list}
        filingReady={filingReady}
        channels={channels}
        onClose={() => setOpenId(null)}
        onChange={upsert}
        onRemoved={drop}
      />

      <BatchEnrollDialog
        open={batching}
        humans={list}
        channels={channels}
        onOpenChange={setBatching}
        onDone={onBatchDone}
      />
    </div>
  );
}

/** 一张真人卡：封面 + 整体状态 + 各渠道小点 + 名称 + 可用张数 */
function HumanCard({
  human,
  channels,
  onOpen,
}: {
  human: VirtualHumanDto;
  channels: { key: string; name: string; siteLabel: string }[];
  onOpen: () => void;
}) {
  const cover = human.images[0]?.asset;
  const ready = readyImages(human).length;
  const dots = channels.map((c) => {
    const state = humanChannelState(human, c.key);
    return {
      key: c.key,
      label: c.siteLabel,
      state,
      title: `${channelTitle(c)} · ${CHANNEL_FILING_LABEL[state]}`,
    };
  });
  return (
    <li>
      <motion.button
        type="button"
        whileTap={TAP_CARD}
        onClick={onOpen}
        aria-label={human.name}
        className="group/card bg-muted focus-visible:ring-ring/60 relative block aspect-[3/4] w-full overflow-hidden rounded-2xl text-left outline-none [corner-shape:squircle] focus-visible:ring-3"
      >
        {cover && <AssetCover asset={cover} />}
        <FilingStatus status={human.status} cover className="absolute top-2 right-2" />
        <FilingChannelDots items={dots} className="absolute top-2 left-2" />
        <span className="from-cover-scrim text-cover-foreground absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-linear-to-t to-transparent px-3 pt-10 pb-2.5">
          <span className="truncate text-sm font-medium">{human.name}</span>
          <span className="shrink-0 text-[11px] tabular-nums opacity-80">
            可用 {ready}/{human.images.length}
          </span>
        </span>
      </motion.button>
    </li>
  );
}
