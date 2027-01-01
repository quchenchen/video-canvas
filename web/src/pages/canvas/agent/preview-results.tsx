import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Crosshair, ImageOff, RefreshCw } from "lucide-react";
import type { AgentApprovalDto, AgentGenerateItem } from "@/api/agent/type";
import type { AgentController } from "@/hooks/use-agent-controller";
import { MediaPreview } from "@/components/canvas/media-preview";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import { Button } from "@/components/ui/button";
import { serializeChip } from "@/utils/agent/chips";
import { matchedOutputs, previewTasks } from "@/utils/agent/media-preview";
import { readGeneratedOutputs } from "@/utils/canvas/outputs";
import { cn } from "@/lib/utils";
import { ImageLooks, usePreviewNodes } from "./media-card";
import { FrameCompare } from "./preview-controls";

/** 生成确认只使用原审批的计价、数量和顺序。预览不会改变计费模型。 */
export function GenerationSelection({
  items,
  picks,
  disabled,
  toggle,
}: {
  /** 审批原始条目 */
  items: AgentGenerateItem[];
  /** 每一项的选择 */
  picks: boolean[];
  /** 审批发送中锁定 */
  disabled: boolean;
  /** 保持原始下标 */
  toggle: (i: number) => void;
}) {
  const nodes = usePreviewNodes(items.map((i) => i.node_id));
  return (
    <div className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto p-1 @[360px]:grid-cols-3">
      {items.map((item, i) => {
        const node = nodes[i];
        return (
          <button
            type="button"
            key={i}
            aria-pressed={picks[i]}
            disabled={disabled}
            title={item.label + " · " + item.model_name}
            onClick={() => toggle(i)}
            className={cn(
              "bg-chrome-hover hover:bg-foreground/10 focus-visible:ring-node-ring relative flex min-w-0 cursor-pointer flex-col gap-1 rounded-xl p-1.5 text-left text-xs outline-none focus-visible:ring-2 disabled:cursor-default",
              picks[i] && "ring-credit ring-2",
            )}
          >
            <span className="bg-chrome relative grid aspect-video w-full place-items-center overflow-hidden rounded-lg">
              {node?.kind === "image" && node.src ? (
                <MediaPreview src={node.src} mode="thumb" fit="cover" draggable={false} />
              ) : (
                <ImageOff className="text-muted-foreground size-4" />
              )}
              {picks[i] && (
                <Check className="bg-credit text-primary-foreground absolute top-1 right-1 size-5 rounded-full p-1" />
              )}
            </span>
            <span className="w-full truncate font-medium">{item.label}</span>
            <span className="text-muted-foreground w-full truncate">{item.model_name}</span>
            <span className="text-credit tabular-nums">
              ✦ {item.price * item.count}
              {item.count > 1 && ` · ×${item.count}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 只在原始审批回执下展示已对账的图片。历史被裁剪时不能拿当前主图冒充。 */
export function GenerationResults({
  approval,
  ctl,
}: {
  /** 已执行的生成审批 */
  approval: AgentApprovalDto;
  /** 当前会话 */
  ctl: AgentController;
}) {
  const { t } = useTranslation("agent");
  const editor = useCanvasEditor();
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState(false);
  const tasks = previewTasks(
    approval.result,
    Object.values(ctl.state.watches).flatMap((batch) => batch.tasks),
  );
  const nodes = usePreviewNodes(tasks.map((item) => item.id));
  const images = tasks.flatMap((item, index) => {
    const data = nodes[index];
    if (!data || data.kind !== "image") return [];
    const pair = matchedOutputs(readGeneratedOutputs(data), item.task);
    if (!pair && !item.failed) return [];
    return [{ ...item, pair, title: data.label }];
  });
  const current = images.find((image) => image.task === selected) ?? images[0];
  if (!current) return null;
  const failed = images.filter((image) => image.failed && !image.pair);
  const after = current.pair?.after;
  const before = current.pair?.before;
  function retry() {
    const targets = failed
      .map((f) => serializeChip({ type: "node", id: f.id, name: f.title }))
      .join(" ");
    void ctl.send(t("preview.retryMessage", { targets }));
  }
  return (
    <section
      className="bg-chrome-hover mt-2 flex flex-col gap-2 rounded-2xl p-3"
      aria-label={t("preview.result")}
    >
      <div className="flex items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate">{current.title}</span>
        <Button variant="ghost" size="xs" onClick={() => editor.locateNode(current.id)}>
          <Crosshair />
          {t("preview.locate")}
        </Button>
      </div>
      {after && before ? (
        <FrameCompare before={before} after={after} />
      ) : after ? (
        <div className="aspect-video w-full overflow-hidden rounded-xl">
          <MediaPreview mode="full" src={after} alt={current.title} />
        </div>
      ) : null}
      {images.length > 1 && (
        <div className="flex gap-2 overflow-x-auto p-1">
          {images.map((image) => (
            <button
              key={image.task}
              type="button"
              aria-pressed={image.task === current.task}
              onClick={() => {
                setSelected(image.task);
                setEditing(false);
              }}
              title={image.title}
              className="bg-chrome-hover focus-visible:ring-node-ring aria-pressed:ring-credit h-12 w-20 shrink-0 cursor-pointer overflow-hidden rounded-lg text-xs hover:opacity-90 focus-visible:ring-2 aria-pressed:ring-2"
            >
              {image.pair ? (
                <MediaPreview mode="thumb" fit="cover" src={image.pair.after} alt={image.title} />
              ) : (
                <span className="text-destructive">
                  {image.title} · {t("preview.failed")}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {failed.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            disabled={ctl.busy || ctl.sending || editor.readOnly}
            onClick={retry}
          >
            <RefreshCw />
            {t("preview.retry")} · {failed.length}
          </Button>
        )}
        {after && (
          <Button
            size="sm"
            variant="outline"
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            {t("preview.again")}
          </Button>
        )}
      </div>
      {editing && after && <ImageLooks ids={[current.id]} ctl={ctl} />}
    </section>
  );
}
