import {
  hasCanvasCapability,
  useCanvasSession,
} from "@/components/canvas-workbench/canvas-session";

import { Activity, memo, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { useLocation } from "react-router";
import { cancelCanvasPlan, claimCanvasPlan } from "@/store/canvas-plan";
import { AnimatePresence } from "motion/react";
import type { ReactNode } from "react";

import { Camera, Sun, Users } from "lucide-react";
import { toast } from "sonner";
import { DirectorAgentContext, type ConversationProps } from "@/components/director/agent-context";
import { DirectorSkillTarget } from "./agent/director-skill-target";
import { useDirectorStore } from "@/store/director";
import { useCanvasEditor, useCanvasEditorNodes } from "@/components/canvas-editor/editor-api";
import { useAgentController, useAgentModelCatalog } from "@/hooks/use-agent-controller";
import { usePetStore } from "@/store/pet";
import { readSkillDelivery } from "@/store/skill-mount";
import type { CanvasNode } from "@/types";
import { isReferableKind, type RefNode } from "@/utils/agent/selection-refs";

import { AgentHostContext, useAgentHost } from "./agent-host-context";
import { AgentPanel } from "./agent/agent-panel";
import { PetPeek } from "./pet/pet-peek";

/**
 * 画布 Agent 浮窗的全部状态：控制器常驻（收起后运行状态、事件接收照常），⌘/ 开关。
 * 包在 CanvasEditor 外面（要在 ReactFlowProvider 里，取视口用），状态变化只重渲染用到它的外壳组件，
 * 不会牵动整个画布编辑器。
 */
export function AgentHostProvider({
  canvasId,
  children,
}: {
  canvasId: string;
  children: ReactNode;
}) {
  const session = useCanvasSession();
  const enabled =
    !session.state.ended && !!session.agent && hasCanvasCapability(session, "open-agent");
  const { getViewport } = useReactFlow();
  const pending = useMemo(() => readSkillDelivery(canvasId), [canvasId]);
  const targetNodeId = pending?.delivery.directorNodeId;
  const canEdit = hasCanvasCapability(session, "edit-graph");
  const [open, setOpen] = useState(() => !!pending && !targetNodeId);
  const { models, failed, retry } = useAgentModelCatalog(enabled);
  const ctl = useAgentController({
    canvasId,
    models: models ?? [],
    getViewport,
    prepareSend: session.agent?.prepare,
    initialSessionId: pending ? null : undefined,
    enabled,
  });
  // 只打开用户选择的画布。失败或无权使用时保留交接，不能让下一张画布取走。
  useEffect(() => {
    if (!pending || !readSkillDelivery(canvasId)) return;
    if (!enabled || !canEdit || ctl.openFailed || failed || models?.length === 0)
      cancelCanvasPlan(pending.id);
    if (!enabled || (targetNodeId && !canEdit)) {
      toast.warning(
        targetNodeId
          ? "无法打开指定导演台，请检查画布编辑和小镜权限。已保留技能选择。"
          : "当前画布无法使用小镜，请检查画布权限",
      );
      return;
    }
    if (failed || models?.length === 0) {
      toast.warning(failed ? "小镜模型加载失败" : "暂时没有可用的 Agent 模型", {
        action: { label: "重试", onClick: retry },
      });
      return;
    }
  }, [canvasId, enabled, models, pending, failed, retry, targetNodeId, canEdit, ctl.openFailed]);
  const toggle = useCallback(() => {
    if (!enabled) return;
    if (failed) {
      retry();
      setOpen(true);
      return;
    }
    if (!open && models?.length === 0) return;
    setOpen((current) => !current);
  }, [enabled, models, open, failed, retry]);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        !useDirectorStore.getState().nodeId &&
        !event.defaultPrevented &&
        (event.metaKey || event.ctrlKey) &&
        event.key === "/"
      ) {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, toggle]);
  const value = useMemo(
    () => ({ models, open: enabled && open && !failed && models?.length !== 0, toggle, ctl }),
    [ctl, enabled, failed, models, open, toggle],
  );
  const director = useMemo(
    () =>
      session.state.ended || !hasCanvasCapability(session, "edit-graph")
        ? null
        : {
            canvasId,
            deliveryDirectorNodeId: enabled && !failed && models?.length ? targetNodeId : undefined,
            enabled,
            models,
            ctl,
            saveNow: session.commands.saveNow,
            Panel: DirectorAgentPanel,
          },
    [session, canvasId, enabled, failed, models, ctl, targetNodeId],
  );
  return (
    <AgentHostContext.Provider value={value}>
      <DirectorAgentContext.Provider value={director}>{children}</DirectorAgentContext.Provider>
    </AgentHostContext.Provider>
  );
}

/** 与画布并排的 Agent 侧栏（CanvasEditor 的 aside 插槽）；浮窗时 Agent 盖在画布上（设计稿 画布Agent助手设计 6.8） */
export function AgentDock() {
  const { open } = useAgentHost();
  const host = useContext(DirectorAgentContext);
  const editing = useDirectorStore((s) => !!s.nodeId);
  // 保留画布的输入草稿并暂停其弹层、焦点和快捷键，小镜的控制器始终只有一份。
  return (
    <>
      {host?.deliveryDirectorNodeId && (
        <DirectorSkillTarget
          key={host.canvasId}
          nodeId={host.deliveryDirectorNodeId}
          canvasId={host.canvasId}
        />
      )}
      <Activity mode={editing ? "hidden" : "visible"}>
        <AnimatePresence>{open && <CanvasAgentPanel key="agent-panel" />}</AnimatePresence>
      </Activity>
    </>
  );
}

const DIRECTOR_EMPTY = {
  title: "和小镜一起搭场景",
  subtitle: "调整当前导演台的人物、机位和灯光。",
  starters: [
    {
      icon: Users,
      label: "双人对话",
      description: "摆位与正反打",
      text: "让两个人隔桌相对，设置双人中景和两个正反打机位，保持视线连贯。",
    },
    {
      icon: Camera,
      label: "设计运镜",
      description: "从全景推向主体",
      text: "从全景缓慢推近主体，安排起止机位，保留原有关键帧。",
    },
    {
      icon: Sun,
      label: "黄昏布光",
      description: "暖色侧光与低环境光",
      text: "保留构图，调整为暖金色的黄昏侧光，降低环境光。",
    },
  ],
  hint: null,
};

// 导演台的播放头逐帧刷新，不让时间变化带着消息列表和编辑器一起渲染。
const DirectorAgentPanel = memo(function DirectorAgentPanel(props: ConversationProps) {
  return <CanvasAgentPanel director={props} />;
});

function CanvasAgentPanel({ director }: { director?: ConversationProps }) {
  const nodes = useCanvasEditorNodes();
  const { ctl, models, toggle } = useAgentHost();
  const editor = useCanvasEditor();
  const { canvasId, readOnly } = editor;
  const session = useCanvasSession();
  const location = useLocation();
  const directorReady =
    !director ||
    (!readOnly &&
      nodes.some(
        (node) =>
          node.id === director.nodeId && node.type === "canvas" && node.data.kind === "director",
      ));
  // 桌宠活跃时，浮窗打开后画布上的小镜收起，换成趴在输入框上沿探头
  const petActive = usePetStore((s) => s.active);
  // 画布选中的节点 id（含组）。nodes 拖动时每帧都是新数组，这里拼成字符串再拆，选中没变时引用不变
  const selectionKey = nodes
    .filter((node) => node.selected)
    .map((node) => node.id)
    .join("\n");
  const selection = useMemo(() => (selectionKey ? selectionKey.split("\n") : []), [selectionKey]);
  /** 输入框里 @ 能引用的节点（组不算） */
  const nodeOptions = useMemo(
    () =>
      nodes
        .filter((node): node is CanvasNode => node.type === "canvas")
        .flatMap((node) => {
          const { kind } = node.data;
          // 导演台由全屏编辑器绑定，常规 @ 候选保持原有媒体引用范围。
          return isReferableKind(kind) ? [{ id: node.id, label: node.data.label, kind }] : [];
        }),
    [nodes],
  );
  /** 选中节点的浅色占位解析标题用：组也要能解析（输入框里 @ 的候选不含组） */
  const refOptions = useMemo(
    () =>
      nodes.flatMap((node): RefNode[] => {
        if (node.type === "group") return [{ id: node.id, label: node.data.label, kind: "group" }];
        const { kind } = node.data;
        return isReferableKind(kind) ? [{ id: node.id, label: node.data.label, kind }] : [];
      }),
    [nodes],
  );
  if (!models?.length) return null;
  return (
    <AgentPanel
      variant={director ? "embedded" : "floating"}
      branded
      label={director ? "小镜 · 3D 导演台" : undefined}
      placeholder={director ? "继续调整人物、机位或灯光…" : undefined}
      emptyCopy={director ? DIRECTOR_EMPTY : undefined}
      contextRefs={
        director
          ? [
              {
                id: director.nodeId,
                label: "导演台 · " + director.label,
                title: "当前导演台：" + director.label,
              },
            ]
          : undefined
      }
      ctl={director ? { ...ctl, send: director.send } : ctl}
      models={models}
      selection={director ? NO_SELECTION : selection}
      nodes={nodeOptions}
      refNodes={refOptions}
      onClose={director?.onClose ?? toggle}
      deliveryTarget={directorReady ? canvasId : undefined}
      acceptPlan={
        director
          ? undefined
          : (ticket) => {
              if (!claimCanvasPlan(canvasId, ticket, location.state?.canvasPlan)) return false;
              if (
                readOnly ||
                session.state.ended ||
                !hasCanvasCapability(session, "edit-graph") ||
                !hasCanvasCapability(session, "open-agent") ||
                editor.graphAdapter.policy === "readonly" ||
                editor.graphAdapter.localSync?.conflict ||
                session.state.conflictCount > 0
              ) {
                toast.warning("当前画布不可编辑或存在冲突，方案已保留在输入框。");
                return false;
              }
              return true;
            }
      }
      deliveryDirectorNodeId={director?.nodeId}
      skillOrigin={director ? "3D 导演台" : "画布小镜"}
      mascot={
        !director && petActive ? (
          <PetPeek busy={ctl.busy} pending={ctl.pending !== null} available />
        ) : undefined
      }
    />
  );
}
const NO_SELECTION: string[] = [];
