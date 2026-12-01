import { useEffect, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { History, LoaderCircle } from "lucide-react";

import { GLASS_POPUP } from "@/components/admin-ui/glass";
import { useFocusNode } from "@/components/canvas-editor/use-focus-node";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { CanvasEdge, CanvasNode } from "@/types";

const STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: "等待中", tone: "text-muted-foreground" },
  queued: { label: "排队中", tone: "text-muted-foreground" },
  running: { label: "生成中", tone: "text-status-running" },
  finalizing: { label: "即将完成", tone: "text-status-running" },
  succeeded: { label: "已完成", tone: "text-status-success" },
  failed: { label: "失败", tone: "text-destructive" },
  canceled: { label: "已取消", tone: "text-muted-foreground" },
  expired: { label: "已超时", tone: "text-destructive" },
};

const KIND: Record<string, string> = {
  video: "视频",
  image: "图片",
  audio: "音频",
  text: "文本",
  "storyboard-split": "拆分镜",
  "character-voice": "角色音色",
};

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** 任务抽屉仅消费会话允许展示的字段。 */
export type CanvasTaskRow = {
  /** 列表键，跨任务类型唯一。 */
  key: string;
  /** 可定位的画布节点 ID。 */
  nodeId: string;
  /** 任务种类。 */
  kind: string;
  /** 服务端任务状态。 */
  status: string;
  /** ISO 时间。 */
  timestamp: string;
  /** 会话授权展示的补充文本。 */
  detail?: string;
  privateDetail?: string;
  /** 只在账户授权范围内提供的积分。 */
  credits?: number;
};

export type CanvasTasksAdapter = {
  list: (signal?: AbortSignal) => Promise<CanvasTaskRow[]>;
  canShowDetails: boolean;
  refresh: (signal?: AbortSignal) => Promise<void>;
  subscribe?: (signal: AbortSignal, onChange: (rows: CanvasTaskRow[]) => void) => () => void;
};

export function TaskHistoryList({
  rows,
  loading,
  retry,
  onPicked,
  canShowDetails,
}: {
  rows: CanvasTaskRow[];
  loading: boolean;
  retry?: () => void;
  onPicked: () => void;
  canShowDetails: boolean;
}) {
  const { getNode } = useReactFlow<CanvasNode, CanvasEdge>();
  const focusNode = useFocusNode();

  if (rows.length === 0 || retry) {
    return (
      <div
        role="status"
        className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm"
      >
        {retry ? (
          <>
            <span>任务历史加载失败</span>
            <Button variant="outline" onClick={retry}>
              重试
            </Button>
          </>
        ) : loading ? (
          <>
            <LoaderCircle className="size-4 animate-spin" />
            正在加载任务
          </>
        ) : (
          <>
            <History className="size-8 opacity-40" />
            这张画布还没有生成过内容。
          </>
        )}
      </div>
    );
  }

  return (
    <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto px-2 pb-4">
      {rows.map((row) => {
        const node = getNode(row.nodeId);
        const status = Object.hasOwn(STATUS, row.status) ? STATUS[row.status] : undefined;
        const time = new Date(row.timestamp);
        return (
          <li key={row.key}>
            <button
              type="button"
              disabled={!node}
              className="hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm outline-none disabled:opacity-60"
              onClick={() => {
                if (focusNode(row.nodeId)) onPicked();
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium">
                  {node?.data.label ?? "已删除的节点"}
                  <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                    {Object.hasOwn(KIND, row.kind) ? KIND[row.kind] : row.kind}
                  </span>
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  {[
                    Number.isFinite(time.getTime()) ? timeFormat.format(time) : undefined,
                    row.detail,
                    canShowDetails ? row.privateDetail : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs">
                <span className={cn("font-medium", status?.tone)}>
                  {status?.label ?? "未知状态"}
                </span>
                {canShowDetails && row.credits !== undefined && (
                  <span className="text-muted-foreground font-mono tabular-nums">
                    {row.credits} 积分
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function CanvasTaskHistory({
  open,
  onOpenChange,
  adapter,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adapter: CanvasTasksAdapter;
}) {
  const [result, setResult] = useState<{
    adapter: CanvasTasksAdapter;
    status: "loading" | "ready" | "failed";
    rows: CanvasTaskRow[];
  }>();
  const [retryAdapter, setRetryAdapter] = useState<{ adapter: CanvasTasksAdapter }>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let receivedUpdate = false;
    setResult({ adapter, status: "loading", rows: [] });
    const load = async () => {
      try {
        if (retryAdapter?.adapter === adapter) await adapter.refresh(controller.signal);
        controller.signal.throwIfAborted();
        const nextRows = await adapter.list(controller.signal);
        if (controller.signal.aborted || receivedUpdate) return;
        setResult({ adapter, status: "ready", rows: nextRows });
      } catch {
        if (!controller.signal.aborted && !receivedUpdate)
          setResult({ adapter, status: "failed", rows: [] });
      }
    };
    void load();
    const unsubscribe = adapter.subscribe?.(controller.signal, (nextRows) => {
      if (controller.signal.aborted) return;
      receivedUpdate = true;
      setResult({ adapter, status: "ready", rows: nextRows });
    });
    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }, [adapter, open, retryAdapter]);

  const visible = result?.adapter === adapter ? result : undefined;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        className={cn(GLASS_POPUP, "border-chrome-border w-96 gap-0 sm:max-w-96")}
      >
        <SheetHeader>
          <SheetTitle>任务历史</SheetTitle>
          <SheetDescription className="sr-only">这张画布上的生成记录</SheetDescription>
        </SheetHeader>
        <DialogSession open={open}>
          <TaskHistoryList
            rows={visible?.rows ?? []}
            loading={visible?.status === "loading" || (open && !visible)}
            onPicked={() => onOpenChange(false)}
            canShowDetails={adapter.canShowDetails}
            retry={visible?.status === "failed" ? () => setRetryAdapter({ adapter }) : undefined}
          />
        </DialogSession>
      </SheetContent>
    </Sheet>
  );
}
