import { useState } from "react";
import { Position, useReactFlow } from "@xyflow/react";
import { AudioLines, PanelsTopLeft, Scissors, Loader2 } from "lucide-react";
import { NodeCard } from "@/components/canvas";
import { BaseNodeContent } from "@/components/canvas/base-node";
import { Button } from "@/components/ui/button";
import { emptyTimeline } from "@/components/timeline-editor/model";
import type { EditorClip } from "@/components/timeline-editor/types";
import { useCanvasReadOnly } from "@/utils/canvas/read-only";
import { cutSummary, cutMedia } from "@/utils/canvas/cut-timeline";
import { formatMediaDuration } from "@/utils/canvas/media-lod";
import type { CanvasNode, CanvasNodeData } from "@/types";
import { useCutEditor } from "./cut-editor";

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

export function CutCanvasNode({ id, data }: { id: string; data: CanvasNodeData }) {
  const readOnly = useCanvasReadOnly();
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const editor = useCutEditor();
  const timeline = data.timeline ?? EMPTY;
  const { count, cover, durationMs, audioOnly } = cutSummary(timeline);
  const Icon = audioOnly ? AudioLines : PanelsTopLeft;
  return (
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
            <Cover key={JSON.stringify([cover.id, cover.inMs, cutMedia(cover).url])} clip={cover} />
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
          {editor?.busy.has(id) && (
            <Loader2
              aria-label="正在导出"
              className="text-muted-foreground size-4 animate-spin motion-reduce:animate-none"
            />
          )}
          <Button size="sm" className="nodrag nopan" onClick={() => editor?.enter(id)}>
            进入剪辑台
          </Button>
        </div>
      </BaseNodeContent>
    </NodeCard>
  );
}
