import { lazy, Suspense, useState } from "react";
import { Position, useReactFlow } from "@xyflow/react";
import { AudioLines, PanelsTopLeft, Scissors, Download, Loader2 } from "lucide-react";
import { DialogSession } from "@/components/dialog-session";
import { NodeCard } from "@/components/canvas";
import { BaseNodeContent } from "@/components/canvas/base-node";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { emptyTimeline } from "@/components/timeline-editor/model";
import type { EditorClip } from "@/components/timeline-editor/types";
import { useCanvasReadOnly } from "@/utils/canvas/read-only";
import { cutSummary, cutMedia } from "@/utils/canvas/cut-timeline";
import { formatMediaDuration } from "@/utils/canvas/media-lod";
import type { CanvasNode, CanvasNodeData } from "@/types";
import { useCutExport } from "./use-cut-export";
import { useCanvasEditor } from "./editor-api";
import { useSelectNode } from "./use-focus-node";

const Workspace = lazy(() => import("./cut-workspace"));
const EMPTY = emptyTimeline();

/** 静止的视频封面定位到裁剪入点，竖屏素材等比显示。 */
function Cover({ clip }: { clip: EditorClip }) {
  const [failed, setFailed] = useState(false);
  const { url } = cutMedia(clip);
  if (failed || !url) return <span>封面不可用</span>;
  const cls = "absolute inset-0 size-full object-contain";
  if (clip.type === "image")
    return (
      <img
        className={cls}
        src={url}
        alt="剪辑封面"
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  return (
    <video
      className={cls}
      muted
      playsInline
      preload="metadata"
      src={url + "#t=" + (clip.inMs / 1000 || 0.001)}
      aria-label="剪辑封面"
      onError={() => setFailed(true)}
    />
  );
}

function CutSaveState() {
  const { saveStatus, saveNow } = useCanvasEditor();
  const labels = {
    saving: "正在保存",
    saved: "已保存",
    loading: "加载中",
    error: "保存失败 · 重试",
    conflict: "存在冲突",
    ended: "会话已结束",
  };
  return (
    <button
      className="text-muted-foreground max-sm:hidden shrink-0 text-xs"
      disabled={saveStatus !== "error"}
      onClick={() => void saveNow()}
    >
      {labels[saveStatus]}
    </button>
  );
}

export function CutCanvasNode({ id, data }: { id: string; data: CanvasNodeData }) {
  const [open, setOpen] = useState(false);
  const readOnly = useCanvasReadOnly();
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const selectNode = useSelectNode();
  const timeline = data.timeline ?? EMPTY;
  const exportCut = useCutExport(id, readOnly);
  const { count, cover, durationMs, audioOnly } = cutSummary(timeline);
  const Icon = audioOnly ? AudioLines : PanelsTopLeft;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next && !readOnly) selectNode(id);
        setOpen(next);
      }}
    >
      <NodeCard
        title={data.label}
        icon={<Scissors />}
        width={320}
        onRename={readOnly ? undefined : (label) => updateNodeData(id, { label })}
        handles={[
          { type: "target", position: Position.Left },
          {
            type: "source",
            position: Position.Right,
            hidden: !data.assetId || !data.src,
            label: "成片输出",
          },
        ]}
      >
        <BaseNodeContent className="gap-0">
          <div className="bg-muted text-muted-foreground relative flex aspect-video flex-col items-center justify-center gap-2 text-sm">
            {cover ? (
              <Cover
                key={JSON.stringify([cover.id, cover.inMs, cutMedia(cover).url])}
                clip={cover}
              />
            ) : (
              <>
                <Icon className="size-6" />
                {audioOnly ? "纯音频" : count ? "无可见画面" : "时间线为空"}
              </>
            )}
          </div>
          <div className="flex items-center justify-between p-3">
            <span className="text-muted-foreground text-xs tabular-nums">
              {count} 个片段 · {(formatMediaDuration(durationMs) ?? "0:00").padStart(5, "0")}
            </span>
            {exportCut.busy && (
              <Loader2
                aria-label="正在导出"
                className="text-muted-foreground size-4 animate-spin motion-reduce:animate-none"
              />
            )}
            <DialogTrigger render={<Button size="sm" className="nodrag nopan" />}>
              进入剪辑台
            </DialogTrigger>
          </div>
        </BaseNodeContent>
      </NodeCard>

      <DialogContent
        data-cut-editor=""
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        showCloseButton={false}
        className="nokey nodrag nopan nowheel bg-background flex h-dvh max-w-full flex-col gap-2 rounded-none p-3 sm:max-w-full"
      >
        <header className="flex items-center gap-3">
          <DialogClose render={<Button variant="outline" size="sm" />}>返回画布</DialogClose>
          <DialogTitle className="min-w-0 flex-1 truncate">{data.label}</DialogTitle>
          {exportCut.enabled && <CutSaveState />}
          {exportCut.enabled && (
            <Button
              size="sm"
              disabled={!count || exportCut.busy}
              onClick={() => void exportCut.submit(timeline)}
            >
              {exportCut.busy ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Download />
              )}
              {exportCut.busy ? "正在导出…" : "导出到画布"}
            </Button>
          )}
        </header>
        <DialogSession open={open}>
          <Suspense fallback={<span>正在打开剪辑台…</span>}>
            <Workspace id={id} timeline={timeline} readOnly={readOnly} active={open} />
          </Suspense>
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}
