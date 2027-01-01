import { useMemo, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { Crosshair, Minus, Plus, Undo2 } from "lucide-react";
import type { CanvasNode, CanvasNodeData, NodeStoryboard } from "@/types";
import { useCanvasEditor, useCanvasEditorNodes } from "@/components/canvas-editor/editor-api";
import {
  hasCanvasCapability,
  useCanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import { Button } from "@/components/ui/button";
import type { AgentController } from "@/hooks/use-agent-controller";
import { useAgentHighlight } from "@/store/agent-highlight";
import type { SummaryCard } from "@/utils/agent/card";
import {
  adjustTime,
  lookMessage,
  retime,
  timingDraft,
  type Pace,
} from "@/utils/agent/media-preview";
import { InfoCard } from "./info-card";
import { LookPicker, ShotPlayer, type PreviewFrame } from "./preview-controls";

/** 仅订阅目标数据。拖拽位置、视口变化不更新预览。 */
export function usePreviewNodes(ids: readonly string[]) {
  return useCanvasEditorNodes(
    useShallow((nodes) => {
      const byId = new Map(nodes.map((n) => [n.id, n]));
      return ids.map((id) => {
        const node = byId.get(id);
        return node?.type === "canvas" ? node.data : undefined;
      });
    }),
  );
}

/** 过滤过期引用和错类型节点，绝不以标题回查替代已删除的对象。 */
function frameFor(id: string, node: CanvasNodeData | undefined): PreviewFrame {
  return {
    id,
    title: node?.label || id,
    src:
      node?.kind === "image" && node.mediaType !== "video" && node.mediaType !== "audio"
        ? (node.src ?? null)
        : null,
  };
}

/** 生成走普通会话，不能把一张旧卡的询价指令当作当前任务的插话。 */
export function ImageLooks({
  ids,
  ctl,
}: {
  /** 引用的图片节点 */
  ids: string[];
  /** 当前画布会话 */
  ctl: AgentController;
}) {
  const { t } = useTranslation("agent");
  const editor = useCanvasEditor();
  const nodes = usePreviewNodes(ids);
  const [error, setError] = useState(false);
  const frames = ids.map((id, i) =>
    frameFor(id, nodes[i]?.status === "running" ? undefined : nodes[i]),
  );
  const session = useCanvasSession();
  const locked =
    editor.readOnly ||
    !session ||
    session.state.ended ||
    !hasCanvasCapability(session, "generate") ||
    !hasCanvasCapability(session, "edit-graph")
      ? t("preview.locked")
      : ctl.busy || ctl.sending
        ? t("preview.waiting")
        : "";
  return (
    <>
      {error && (
        <p role="alert" className="text-status-warning text-xs">
          {t("preview.sourceChanged")}
        </p>
      )}
      <LookPicker
        key={JSON.stringify(ids)}
        frames={frames}
        locked={locked}
        onRequest={(targets, look) => {
          const latest = new Map(editor.getNodes().map((n) => [n.id, n]));
          const valid = targets.every((f) => {
            const n = latest.get(f.id);
            return (
              n?.type === "canvas" &&
              n.data.kind === "image" &&
              n.data.src === f.src &&
              n.data.status !== "running"
            );
          });
          setError(!valid);
          if (!valid || locked) return Promise.resolve(false);
          return ctl.send(
            lookMessage(
              targets.map(({ id, title }) => ({ id, label: title })),
              look,
            ),
          );
        }}
      />
    </>
  );
}

/** 直接复用分镜表编辑路径和画布自身的保存、撤销与版本冲突机制。 */
function TimingEditor({
  board,
  id,
  ctl,
  blocked,
}: {
  /** 实时表，和进入编辑时的快照分开 */
  board: NodeStoryboard;
  /** 分镜表节点 */
  id: string;
  /** 画布会话 */
  ctl: AgentController;
  /** 拆分任务正在改这张表 */
  blocked: boolean;
}) {
  const { t } = useTranslation("agent");
  const editor = useCanvasEditor();
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const [base, setBase] = useState(board);
  const [selected, setSelected] = useState(() => Math.floor(board.shots.length / 2));
  const [pace, setPace] = useState<Pace | null>("suspense");
  const [draft, setDraft] = useState(() => timingDraft(board, "suspense"));
  const [previous, setPrevious] = useState<NodeStoryboard | null>(null);
  const [tryingLook, setTryingLook] = useState(false);
  const ids = base.shots.map((s) => s.imageNodeId ?? "");
  const linked = usePreviewNodes(ids);
  const frames = base.shots.map((s, i) => ({
    id: s.id,
    title: s.scene || t("preview.shot", { no: i + 1 }),
    src: frameFor(ids[i], linked[i]).src ?? s.image?.src ?? null,
  }));
  const available = [
    ...new Set(ids.filter((v, i) => v && linked[i]?.kind === "image" && linked[i]?.src)),
  ];
  const stale = useMemo(
    () => board !== base && JSON.stringify(board.shots) !== JSON.stringify(base.shots),
    [board, base],
  );
  const session = useCanvasSession();
  const locked =
    editor.readOnly ||
    blocked ||
    !session ||
    session.state.ended ||
    !hasCanvasCapability(session, "edit-graph") ||
    ["conflict", "error", "ended", "loading"].includes(editor.saveStatus)
      ? t("preview.locked")
      : ctl.busy || ctl.sending
        ? t("preview.waiting")
        : "";
  const unchanged = base.shots.every((s, i) => Math.round(s.duration * 10) === draft[i]);

  function change(index: number, delta: number) {
    setPace(null);
    setDraft((values) => adjustTime(values, index, delta));
  }
  function apply(undo = false) {
    if (locked || stale) return;
    const values =
      undo && previous ? previous.shots.map((s) => Math.round(s.duration * 10)) : draft;
    const next = retime(base, board, values);
    if (!next) return;
    updateNodeData(id, (node) => {
      if (node.data.kind !== "storyboard" || node.data.storyboardSplitRunning) return {};
      const storyboard = retime(base, node.data.storyboard, values);
      return storyboard ? { storyboard } : {};
    });
    setPrevious(undo ? null : base);
    setBase(next);
    setDraft(values);
    if (undo) setPace(null);
    useAgentHighlight.getState().touch([id]);
  }
  if (stale)
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-status-warning">
        {t("preview.stale")}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setBase(board);
            setDraft(timingDraft(board, "suspense"));
            setPace("suspense");
            setSelected(0);
            setPrevious(null);
            setTryingLook(false);
          }}
        >
          {t("preview.reload")}
        </Button>
      </div>
    );
  const value = draft[selected];
  return (
    <div className="flex flex-col gap-2 text-xs tabular-nums">
      {previous && (
        <div className="flex items-center justify-between text-status-success">
          {t("preview.applied")}
          <Button variant="ghost" disabled={!!locked} size="xs" onClick={() => apply(true)}>
            <Undo2 />
            {t("preview.undo")}
          </Button>
        </div>
      )}
      {tryingLook ? (
        <ImageLooks ids={available} ctl={ctl} />
      ) : (
        <>
          <ShotPlayer
            key={draft.join(",")}
            frames={frames}
            times={draft}
            selected={selected}
            onSelect={setSelected}
          />
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="bg-chrome-hover flex rounded-full p-0.5">
              {(["brisk", "suspense", "gentle"] as const).map((k) => (
                <Button
                  key={k}
                  size="xs"
                  variant={pace === k ? "secondary" : "ghost"}
                  aria-pressed={pace === k}
                  onClick={() => {
                    setPace(k);
                    setDraft(timingDraft(base, k));
                  }}
                >
                  {t(`preview.${k}`)}
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("preview.dec")}
                disabled={value <= 10}
                onClick={() => change(selected, -5)}
              >
                <Minus />
              </Button>
              <output>{t("preview.time", { time: (value / 10).toFixed(1) })}</output>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("preview.inc")}
                disabled={value >= 600}
                onClick={() => change(selected, 5)}
              >
                <Plus />
              </Button>
            </div>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("preview.locate")}
          aria-label={t("preview.locate")}
          onClick={() => editor.locateNode(id)}
        >
          <Crosshair />
        </Button>
        {(available.length > 0 || tryingLook) && (
          <Button size="sm" variant="ghost" onClick={() => setTryingLook(!tryingLook)}>
            {t(tryingLook ? "preview.edit" : "preview.style")}
          </Button>
        )}
        {!tryingLook && (
          <Button
            size="sm"
            className="ml-auto"
            title={locked || (unchanged ? t("preview.noChange") : undefined)}
            disabled={!!locked || unchanged}
            onClick={() => apply()}
          >
            {t("preview.apply")}
          </Button>
        )}
      </div>
      {locked && !tryingLook && <span className="text-muted-foreground">{locked}</span>}
    </div>
  );
}

/** 旧客户端仍能阅读 rows。增强组件仅在普通画布里挂载。 */
export function MediaCard({
  card,
  ctl,
}: {
  /** 经两层校验的消息摘要 */
  card: SummaryCard;
  /** 当前画布会话 */
  ctl: AgentController;
}) {
  const { t } = useTranslation("agent");
  const ids = card.rows.flatMap((row) =>
    row.ref?.type === "node" && row.ref.key ? [row.ref.key] : [],
  );
  const nodes = usePreviewNodes(ids);
  const board = nodes[0]?.kind === "storyboard" ? nodes[0].storyboard : null;
  const timing = card.preview === "shot_timing";
  if (timing ? !board?.shots.length : !nodes.some((n) => n?.kind === "image" && n.src))
    return <InfoCard card={card} scope="canvas" />;
  return (
    <section
      aria-label={card.title}
      className="bg-chrome-hover ring-chrome-border flex flex-col gap-2 rounded-2xl p-3 ring-1"
    >
      <h3 className="text-sm font-semibold wrap-anywhere">{card.title}</h3>
      {timing && board ? (
        <TimingEditor
          board={board}
          id={ids[0]}
          ctl={ctl}
          blocked={!!nodes[0]?.storyboardSplitRunning}
        />
      ) : (
        <ImageLooks ids={ids} ctl={ctl} />
      )}
      <details className="text-muted-foreground text-xs">
        <summary className="cursor-pointer py-1 hover:text-foreground">{t("preview.why")}</summary>
        <InfoCard card={card} scope="canvas" />
      </details>
    </section>
  );
}

/** 已有对话只放一个入口，空会话可以直接调预览。 */
export function SelectionPreview({
  card,
  ctl,
  initial,
}: {
  /** 从选区生成，不依赖模型回信 */
  card: SummaryCard;
  /** 当前会话 */
  ctl: AgentController;
  /** 空会话首次显示时展开 */
  initial: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return open ? (
    <MediaCard card={card} ctl={ctl} />
  ) : (
    <Button variant="outline" className="w-fit" size="sm" onClick={() => setOpen(true)}>
      {card.title}
    </Button>
  );
}
