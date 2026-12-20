import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { readSkillDelivery } from "@/store/skill-mount";
import { useDirectorStore } from "@/store/director";
import { assistantUnavailable, directorMessage, stageSendBlock } from "@/utils/director/assistant";
import type { Stage3DSaveStatus } from "@/utils/stage3d/session";
import { DirectorAgentContext, type ConversationProps } from "./agent-context";

type Send = ConversationProps["send"];
const refuse = (reason: string) => {
  toast.error(reason, { id: "director-agent-error" });
  return false;
};

/** 复用画布会话，发送前等待本地舞台和画布同步，避免在保存期间串到其他舞台或会话。 */
export function useDirectorAgent(nodeId: string, status: Stage3DSaveStatus) {
  const host = useContext(DirectorAgentContext);
  const readOnly = useDirectorStore((s) => !!s.readOnlyReason);
  const [expanded, setExpanded] = useState(() => {
    if (!host?.deliveryDirectorNodeId) return false;
    // 选择时为空的画布可能已由其他成员创建导演台，以编辑器最终核对的目标为准。
    const delivery = readSkillDelivery(host.canvasId)?.delivery;
    return delivery?.directorNodeId === nodeId && !delivery.createDirectorIfMissing;
  });
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  // 草稿留在快捷输入组件内，避免每打一个字都重渲染整个导演台。
  const insertExample = useRef<(text: string) => boolean>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const bindTrigger = useCallback((button: HTMLButtonElement | null) => {
    trigger.current = button;
  }, []);
  const visible = !!host && !readOnly;
  const unavailable = assistantUnavailable(!!host?.enabled, host?.models?.length ?? null);
  const open = visible && !unavailable && expanded;
  if (expanded && (!visible || unavailable)) setExpanded(false);
  const latest = useRef({ host, status });
  useLayoutEffect(() => {
    latest.current = { host, status };
    return () => {
      latest.current = { host: null, status };
    };
  }, [host, status]);
  const show = useCallback(() => {
    if (unavailable) {
      toast(unavailable);
      return;
    }
    const stage = useDirectorStore.getState();
    if (stage.playing && !Object.keys(stage.pending).length) stage.setPlaying(false);
    setExpanded(true);
  }, [unavailable]);
  const close = useCallback(() => {
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const toggle = open ? close : show;
  const dispatch = useCallback(
    async (text: string, files: Parameters<Send>[1], quick: boolean) => {
      const message = text.trim() || (files?.length ? "请结合附件调整场景。" : "");
      const { host: before, status: initialStatus } = latest.current;
      const state = useDirectorStore.getState();
      if (
        !message ||
        sending.current ||
        !before ||
        !before.enabled ||
        !before.models?.length ||
        state.nodeId !== nodeId ||
        (state.canvasId && state.canvasId !== before.canvasId)
      )
        return false;
      const { ctl } = before;
      if (ctl.opening || ctl.openFailed || ctl.sending || (quick && (ctl.busy || ctl.pending))) {
        show();
        return false;
      }
      const blocked = stageSendBlock(state, initialStatus);
      if (blocked) return refuse(blocked);
      const target = {
        nodeId,
        cameraId: state.scene?.activeCameraId,
        selectedId: state.selectedId,
      };
      sending.current = true;
      setSaving(true);
      try {
        if (!(await before.saveNow())) return refuse("画布尚未保存，请先处理保存问题再发送");
        const { host: current, status: currentStatus } = latest.current;
        const fresh = useDirectorStore.getState();
        if (
          !current ||
          !current.enabled ||
          !current.models?.length ||
          current.canvasId !== before.canvasId ||
          fresh.nodeId !== nodeId ||
          fresh.sessionId !== state.sessionId
        )
          return false;
        if (
          fresh.baselineEditorKey !== state.baselineEditorKey ||
          current.ctl.session?.id !== ctl.session?.id ||
          current.ctl.activeRun !== ctl.activeRun ||
          current.ctl.pending?.id !== ctl.pending?.id ||
          current.ctl.opening ||
          current.ctl.openFailed ||
          current.ctl.sending
        )
          return refuse("场景或对话已更新，请核对后再发送");
        const problem = stageSendBlock(fresh, currentStatus);
        if (problem) return refuse(problem);
        const ok = await current.ctl.send(directorMessage(target, message), files);
        if (ok && quick && useDirectorStore.getState().sessionId === state.sessionId) show();
        return ok;
      } catch {
        return refuse("发送失败，请检查连接后重试");
      } finally {
        sending.current = false;
        setSaving(false);
      }
    },
    [nodeId, show],
  );
  const send: Send = useCallback((text, files) => dispatch(text, files, false), [dispatch]);
  const ctl = host?.ctl;
  const promptStatus = ctl?.pending
    ? "小镜在等你确认"
    : ctl?.busy
      ? "小镜正在处理，查看进度"
      : ctl?.openFailed
        ? "对话加载失败，打开重试"
        : ctl?.opening
          ? "正在加载对话…"
          : null;
  const fillPrompt =
    visible && !unavailable && !promptStatus && !saving && !ctl?.sending
      ? (text: string) => {
          if (!insertExample.current?.(text)) return false;
          setExpanded(false);
          return true;
        }
      : undefined;
  const quickSend = useCallback((text: string) => dispatch(text, undefined, true), [dispatch]);
  return {
    host,
    nodeId,
    visible,
    open,
    unavailable,
    show,
    close,
    toggle,
    bindTrigger,
    sending: saving || !!host?.ctl.sending,
    send,
    quickSend,
    promptStatus,
    insertExample,
    fillPrompt,
  };
}
export type DirectorAgent = ReturnType<typeof useDirectorAgent>;
