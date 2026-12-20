import { Clock, X } from "lucide-react";

import { DirectorTimeline } from "./director-timeline";

/**
 * 紧凑/极短屏下的时间轴浮层：自带标题条和可点击关闭入口，z-index 低于导出弹窗。
 * @param onClose 关闭浮层
 */
export function TimelineOverlay({ onClose }: { onClose: () => void }) {
  return (
    <div
      data-director-overlay
      className="bg-card border-border absolute inset-x-0 bottom-0 z-20 flex h-[min(360px,calc(100%-56px))] flex-col border-t shadow-2xl"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="border-border flex h-9 shrink-0 items-center justify-between border-b px-2.5">
        <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
          <Clock className="size-3.5" />
          时间轴
        </span>
        <button
          type="button"
          title="关闭时间轴浮层"
          aria-label="关闭时间轴浮层"
          onClick={onClose}
          className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-2"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 [&>section]:h-full">
        <DirectorTimeline />
      </div>
    </div>
  );
}
