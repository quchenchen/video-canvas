import type {
  ChannelFilingState,
  FilingStatus as FilingStatusValue,
} from "@/api/virtual-human/type";
import { cn } from "@/lib/utils";
import {
  CHANNEL_FILING_LABEL,
  FILING_LABEL,
  type ChannelFilingView,
} from "@/utils/virtual-human/virtual-human";

/** 各状态的圆点颜色：备案中闪烁，提示还在等结果；未提交是灰点 */
const DOT: Record<ChannelFilingState, string> = {
  pending: "bg-amber-500 motion-safe:animate-pulse",
  active: "bg-emerald-500",
  failed: "bg-destructive",
  none: "bg-muted-foreground/40",
};

/**
 * 备案状态标记：圆点 + 文案。cover 为 true 时用遮罩底，压在图片封面上也看得清。
 * @param status 整体备案状态
 * @param cover 是否压在封面上
 */
export function FilingStatus({
  status,
  cover,
  className,
}: {
  status: FilingStatusValue;
  cover?: boolean;
  className?: string;
}) {
  return (
    <span
      data-slot="filing-status"
      data-status={status}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] whitespace-nowrap",
        cover
          ? "bg-cover-scrim text-cover-foreground backdrop-blur-sm"
          : "bg-chrome-hover ring-chrome-border text-foreground ring-1",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", DOT[status])} />
      {FILING_LABEL[status]}
    </span>
  );
}

/**
 * 按渠道显示的备案标记：`方舟 · 可用` / `BytePlus · 审核中` / `方舟 · 未提交`。
 * 传 onRetry 时，失败和未提交的渠道可以点（补交或重试该渠道），其余渠道只读。
 * @param filings 每个可备案渠道一条（由 imageFilings 生成）
 * @param cover 是否压在图片封面上
 * @param onRetry 点某个渠道补交；不传则全部只读
 * @param busyChannel 正在提交的渠道 key，按钮禁用并降低不透明度
 */
export function FilingChannelChips({
  filings,
  cover,
  onRetry,
  busyChannel,
  className,
}: {
  filings: ChannelFilingView[];
  cover?: boolean;
  onRetry?: (channelKey: string) => void;
  busyChannel?: string | null;
  className?: string;
}) {
  if (filings.length === 0) return null;
  return (
    <ul data-slot="filing-channel-chips" className={cn("flex flex-wrap gap-1", className)}>
      {filings.map((f) => {
        const actionable = !!onRetry && (f.status === "failed" || f.status === "none");
        const title = [
          f.channelName && f.channelName !== f.siteLabel
            ? `${f.siteLabel} · ${f.channelName}`
            : f.siteLabel,
          CHANNEL_FILING_LABEL[f.status],
          f.error,
          actionable ? "点击补交" : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const body = (
          <>
            <span aria-hidden className={cn("size-1.5 rounded-full", DOT[f.status])} />
            {f.siteLabel} · {CHANNEL_FILING_LABEL[f.status]}
          </>
        );
        const tone = cn(
          "inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-[11px] whitespace-nowrap",
          cover
            ? "bg-cover-scrim text-cover-foreground backdrop-blur-sm"
            : "bg-chrome-hover ring-chrome-border text-foreground ring-1",
        );
        return (
          <li key={f.channelKey}>
            {actionable ? (
              <button
                type="button"
                title={title}
                aria-label={title}
                disabled={busyChannel === f.channelKey}
                onClick={() => onRetry?.(f.channelKey)}
                className={cn(
                  tone,
                  "focus-visible:ring-ring/60 outline-none focus-visible:ring-3",
                  "hover:bg-chrome-border/60 disabled:cursor-progress disabled:opacity-60",
                  f.status === "failed" && "text-destructive",
                )}
              >
                {body}
              </button>
            ) : (
              <span title={title} className={tone}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 卡片角落的渠道小点：每个可备案渠道一个点 + 短标签，悬停看状态。
 * 列表上不放大段文字，只用颜色回答「这张脸在方舟 / BytePlus 都备案了吗」。
 * @param items 每个渠道一条：标签、状态、悬停说明
 */
export function FilingChannelDots({
  items,
  className,
}: {
  items: { key: string; label: string; state: ChannelFilingState; title: string }[];
  className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      data-slot="filing-channel-dots"
      className={cn("flex flex-wrap items-center gap-1", className)}
    >
      {items.map((it) => (
        <li
          key={it.key}
          title={it.title}
          className="bg-cover-scrim text-cover-foreground inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-[10px] backdrop-blur-sm"
        >
          <span aria-hidden className={cn("size-1.5 rounded-full", DOT[it.state])} />
          {it.label}
        </li>
      ))}
    </ul>
  );
}
