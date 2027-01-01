import { useTranslation } from "react-i18next";
import type { ComposeAction } from "@/utils/agent/compose-action";
import { toast } from "sonner";
import type { Ref } from "react";
import { motion } from "motion/react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Square,
  BookmarkPlus,
  NotebookPen,
  LoaderCircle,
} from "lucide-react";

import type { AgentModelDto } from "@/api/agent/type";
import { ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ModelLogo } from "@/components/model-logo";
import { vendorOf } from "@/constants/vendors";
import { TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useAgentSettings } from "@/store/agent-settings";
import type { AgentAttachments } from "@/hooks/use-agent-attachments";
import { attachmentBlockReason } from "@/utils/agent/attachments";
import type { RefNode } from "@/utils/agent/selection-refs";

import { AgentEditor, type AgentEditorHandle, type NodeOption } from "./agent-editor";
import { AttachPopover } from "./attach-popover";
import { AttachmentTray } from "./attachment-tray";
import { ContextChips, type ContextRef } from "./context-chips";
import { ContextRing } from "./context-ring";
import { ModelPopover } from "./model-popover";
import { SkillPopover } from "./skill-popover";
import { AGENT_BAR_BTN, AGENT_POP, AGENT_PICKER_ROW } from "./styles";

/** 底栏右侧显示当前 Agent 模型，长名称在空间不足时换行。 */
function AgentModelMenu({
  models,
  modelKey,
  busy,
  compact = false,
}: {
  /** 普通画布的底栏只显示模型名称。 */
  compact?: boolean;
  models: AgentModelDto[];
  modelKey: string;
  busy: boolean;
}) {
  const patch = useAgentSettings((s) => s.patch);
  const current = models.find((m) => m.key === modelKey);
  return (
    <Popover>
      <ChromeTooltip label={busy ? "运行中不能换模型" : (current?.name ?? "Agent 模型")}>
        <PopoverTrigger
          disabled={busy}
          aria-label="Agent 模型"
          className={cn(
            AGENT_BAR_BTN,
            "h-auto min-h-8 min-w-0 shrink py-1 text-left whitespace-normal",
            compact && "rounded-full text-[13px] text-muted-foreground disabled:opacity-100",
          )}
        >
          {!compact && (
            <ModelLogo
              vendor={current?.vendor}
              name={current?.name ?? ""}
              className="size-4 rounded-[5px]"
            />
          )}
          <span className="min-w-0 leading-tight wrap-anywhere">{current?.name ?? "未选"}</span>
          {!compact && <ChevronDown className="size-3.5 shrink-0" />}
        </PopoverTrigger>
      </ChromeTooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className={cn(
          AGENT_POP,
          "w-[min(260px,calc(100vw-24px))] origin-bottom-right gap-0.5 p-1.5",
        )}
      >
        <p className="text-muted-foreground px-2.5 pt-1 pb-0.5 text-xs">Agent 模型</p>
        <div
          role="radiogroup"
          aria-label="Agent 模型"
          className="flex max-h-80 flex-col overflow-y-auto"
        >
          {models.map((m) => (
            <button
              key={m.key}
              type="button"
              role="radio"
              aria-checked={m.key === modelKey}
              onClick={() => patch({ modelKey: m.key })}
              className="hover:bg-chrome-hover focus-visible:ring-node-ring/60 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2"
            >
              <ModelLogo vendor={m.vendor} name={m.name} className="size-7" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{m.name}</span>
                {vendorOf(m.vendor) && (
                  <span className="text-muted-foreground block truncate text-[11px]">
                    {vendorOf(m.vendor)?.name}
                  </span>
                )}
              </span>
              {!m.vision && <span className="text-muted-foreground text-[11px]">不能看图</span>}
              {m.key === modelKey && <Check className="size-4" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 输入区可按入口启用的工具。 */
export type ComposerFeatures = {
  /** 附件类型；"images" 只启用图片 */
  attachments?: boolean | "images";
  /** @ 引用节点（和选中节点占位） */
  mentions?: boolean;
  /** 插入生成模型 */
  models?: boolean;
  /** / 插入技能 */
  skills?: boolean;
};

/**
 * 输入区（设计稿 6.8、6.9）：编辑区（画布选中的节点在光标处先是浅色占位，激活输入框后变成行内引用）；
 * 普通画布的加号收纳工具和草稿，底栏右侧保留模型和发送。送往哪里由当前会话决定。
 */
export function AgentComposer({
  text,
  onTextChange,
  onSend,
  onStop,
  canvasInput,
  busy,
  sending,
  models,
  modelKey,
  context,
  selection,
  refNodes,
  editorRef,
  nodes,
  attachments,
  vision,
  features,
  placeholder,
  contextRefs,
  onRemoveContextRef,
}: {
  /** 编辑器里现在的消息文本 */
  text: string;
  onTextChange: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  /** 普通画布的投递方式，后台和短剧不传。 */
  canvasInput?: {
    /** 当前运行阶段允许的动作 */
    action: ComposeAction;
    /** 已保存的下轮草稿 */
    next: string;
    /** 不合法的回答或审批附件 */
    invalid?: string;
    /** 只保存到当前会话 */
    onHold: () => void;
    /** 用户主动取回 */
    onRestore: () => void;
  };
  /** Agent 正在运行（或在等你） */
  busy: boolean;
  /** 正在发出请求 */
  sending: boolean;
  /** 可选的 Agent 模型和当前选中的 */
  models: AgentModelDto[];
  modelKey: string;
  /** 当前会话的上下文用量和模型的上限（Token） */
  context: { tokens: number; window: number };
  /** 画布上选中的节点 id（含组）：输入框光标处显示浅色占位，激活输入框后变成引用 */
  selection: readonly string[];
  /** 解析选中节点标题用的列表（含组） */
  refNodes: readonly RefNode[];
  /** 编辑器的操作：面板用它预填文字，弹层用它插入 chip */
  editorRef: Ref<AgentEditorHandle>;
  /** 画布上能用 @ 引用的节点 */
  nodes: NodeOption[];
  /** 图片附件托盘：加图直接上传成素材，不进画布 */
  attachments: AgentAttachments;
  /** 当前模型能不能看图：不能看图时托盘里有图就不能发送 */
  vision: boolean;
  /** 哪些画布能力可用，缺省全部可用（画布现状） */
  features?: ComposerFeatures;
  /** 输入框的占位文字，缺省是画布 Agent 的 */
  placeholder?: string;
  /** 页面上下文引用（后台助手）：编辑区上方的可移除 chip；缺省没有 */
  contextRefs?: readonly ContextRef[];
  onRemoveContextRef?: (id: string) => void;
}) {
  const { t } = useTranslation("agent");
  const action = canvasInput?.action;
  const decision = action === "answer" || action === "revise";
  const canvas = !!canvasInput;
  const holding = action === "hold";
  const hint =
    action === "answer"
      ? t("compose.answerHint")
      : action === "revise"
        ? t("compose.reviseHint")
        : action === "steer"
          ? t("compose.steerHint")
          : null;
  const canAttach = features?.attachments ?? true;
  const canMention = features?.mentions ?? true;
  const canPickModel = features?.models ?? true;
  const canSkill = features?.skills ?? true;
  const handle = editorRef as { current: AgentEditorHandle | null };
  const empty = !text.trim() && (!canAttach || attachments.items.length === 0);
  /** 执行中复用右下角的按钮。等用户回答或确认时保留发送箭头。 */
  const stopMode = busy && empty && (!canvas || (!decision && !sending));
  const canHold = !!text.trim() && !attachments.items.length && !canvasInput?.next && !sending;
  const blocked = stopMode ? null : attachmentBlockReason(attachments.items, vision);
  const reason = stopMode
    ? null
    : blocked || canvasInput?.invalid || (holding ? t("compose.wait") : null);
  const ready = !stopMode && !empty && !reason && !sending;
  const sendLabel = stopMode
    ? canvas
      ? t("compose.stop")
      : "停止"
    : holding
      ? t("compose.wait")
      : action
        ? t(`compose.${action}`)
        : (blocked ?? (busy ? "插话" : "发送"));
  const menuActions = canvasInput
    ? (close: () => void) => (
        <>
          {!decision && canPickModel && (
            <ModelPopover
              menu
              onPick={(chip) => {
                handle.current?.insertChip(chip);
                close();
              }}
            />
          )}
          {!decision && canSkill && (
            <SkillPopover
              menu
              onPick={(chip) => {
                handle.current?.insertChip(chip);
                close();
              }}
            />
          )}
          {canvasInput.next ? (
            <button
              type="button"
              className={AGENT_PICKER_ROW}
              disabled={busy || !empty || sending}
              title={busy || !empty ? t("compose.canRestore") : canvasInput.next}
              onClick={() => {
                canvasInput.onRestore();
                close();
              }}
            >
              <NotebookPen className="size-4 shrink-0" />
              <span className="min-w-0 truncate">
                {t("compose.restore")} · {canvasInput.next}
              </span>
            </button>
          ) : (
            busy &&
            canHold && (
              <button
                type="button"
                className={AGENT_PICKER_ROW}
                onClick={() => {
                  canvasInput.onHold();
                  close();
                }}
              >
                <BookmarkPlus className="size-4 shrink-0" />
                {t("compose.hold")}
              </button>
            )
          )}
          {busy && (
            <button
              type="button"
              className={AGENT_PICKER_ROW}
              onClick={() => {
                onStop();
                close();
              }}
            >
              <Square className="size-4 shrink-0" />
              {t("compose.stop")}
            </button>
          )}
        </>
      )
    : undefined;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5 p-2.5", canvas && "gap-3 p-3")}>
      {canAttach && (
        <AttachmentTray
          large={canvas}
          items={attachments.items}
          vision={vision}
          onRetry={attachments.retry}
          onRemove={attachments.remove}
        />
      )}
      {contextRefs && contextRefs.length > 0 && (
        <ContextChips refs={contextRefs} onRemove={onRemoveContextRef} />
      )}
      <AgentEditor
        handleRef={editorRef}
        nodes={canMention ? nodes : []}
        selection={canMention && !decision ? selection : []}
        refNodes={refNodes}
        placeholder={
          canvas
            ? (placeholder ?? hint ?? t("compose.placeholder"))
            : busy
              ? "补充要求，Agent 会在下一步看到"
              : (placeholder ?? "描述你的想法，@ 引用节点，/ 插入技能")
        }
        onChange={onTextChange}
        onSubmit={() => {
          if (ready) onSend();
          else if (canvas && reason && !empty) toast.info(reason);
        }}
        onImages={canAttach && !decision ? attachments.add : undefined}
        mentions={canMention}
        skills={canSkill}
      />
      <div className="flex min-w-0 items-center gap-1">
        {canAttach && (
          <AttachPopover
            onAttachDocuments={
              features?.attachments === "images" ? undefined : attachments.addDocuments
            }
            onAttachImages={attachments.add}
            actions={menuActions}
            hasDraft={!!canvasInput?.next}
            allowUploads={!decision}
          />
        )}
        {!canvas && (canPickModel || canSkill) && (
          <div role="group" aria-label="插入工具" className="flex shrink-0 items-center gap-0.5">
            {canPickModel && <ModelPopover onPick={(chip) => handle.current?.insertChip(chip)} />}
            {canSkill && <SkillPopover onPick={(chip) => handle.current?.insertChip(chip)} />}
          </div>
        )}
        <span className="min-w-1 flex-1" />
        <AgentModelMenu compact={canvas} models={models} modelKey={modelKey} busy={busy} />
        {!canvas && <ContextRing tokens={context.tokens} window={context.window} />}
        <ChromeTooltip
          label={reason ?? (sending ? t("compose.sending") : sendLabel)}
          shortcut={stopMode ? "Esc" : "Enter"}
          side="top"
        >
          <motion.button
            type="button"
            aria-label={sendLabel}
            disabled={!stopMode && !ready}
            whileTap={TAP}
            onClick={stopMode ? onStop : onSend}
            className={cn(
              "focus-visible:ring-node-ring/60 ml-0.5 grid size-9 shrink-0 place-items-center rounded-full outline-none transition-[background-color,color,box-shadow] duration-120 focus-visible:ring-2",
              canvas && "size-8",
              ready || (canvas && stopMode)
                ? "bg-foreground text-background hover:bg-foreground/90"
                : stopMode
                  ? "bg-foreground/12 text-foreground hover:bg-foreground/16"
                  : "bg-foreground/10 text-muted-foreground cursor-not-allowed",
            )}
          >
            {sending && canvas ? (
              <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
            ) : stopMode ? (
              <Square aria-hidden className="size-3.5 fill-current" />
            ) : (
              <ArrowUp aria-hidden className="size-5" />
            )}
          </motion.button>
        </ChromeTooltip>
      </div>
    </div>
  );
}
