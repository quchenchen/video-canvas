import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { toast } from "sonner";

import {
  useCanvasEditor,
  useCanvasEditorNodes,
  type CanvasEditorApi,
} from "@/components/canvas-editor/editor-api";
import { NO_WEBGL_MESSAGE, openDirector } from "@/components/director/open-director";
import { useDirectorStore } from "@/store/director";
import { readSkillDelivery, updateDirectorDelivery } from "@/store/skill-mount";
import type { FlowNode } from "@/types";
import { supportsWebGL2 } from "@/utils/director/webgl";

/** 只有选择时空白的画布可新建。指定了已有节点时，删除、重命名或权限变化都不能改投别处。 */
export function DirectorSkillTarget({ canvasId, nodeId }: { canvasId: string; nodeId: string }) {
  const [pending] = useState(() => readSkillDelivery(canvasId));
  const [selected, setSelected] = useState(() =>
    pending?.delivery.createDirectorIfMissing ? undefined : nodeId,
  );
  if (!pending || pending.delivery.directorNodeId !== nodeId) return null;
  return selected ? (
    <OpenSelectedDirector canvasId={canvasId} nodeId={selected} ticket={pending.id} />
  ) : (
    <PrepareDirector
      canvasId={canvasId}
      nodeId={nodeId}
      ticket={pending.id}
      onReady={setSelected}
    />
  );
}

type Target = {
  /** 用户选中的画布。 */
  canvasId: string;
  /** 选中的节点或选择页预留的编号。 */
  nodeId: string;
  /** 避免旧保存结果清理后来选择的技能。 */
  ticket: string;
};

function OpenSelectedDirector({ canvasId, nodeId, ticket }: Target) {
  const editor = useCanvasEditor();
  const node = useCanvasEditorNodes((nodes) => nodes.find((item) => item.id === nodeId));
  useEffect(() => {
    const current = readSkillDelivery(canvasId);
    if (
      current?.id !== ticket ||
      current.delivery.directorNodeId !== nodeId ||
      current.delivery.createDirectorIfMissing
    )
      return;
    if (editor.canvasId !== canvasId || editor.readOnly) {
      toast.warning("当前画布只读，无法在导演台使用小镜。已保留技能选择。");
      return;
    }
    if (node?.type !== "canvas" || node.data.kind !== "director") {
      toast.warning("指定的导演台已不存在，请返回技能广场重新选择。已保留原草稿。");
      return;
    }
    const stage = useDirectorStore.getState();
    if (stage.nodeId && (stage.nodeId !== nodeId || stage.canvasId !== canvasId)) {
      toast.warning("其他导演台正在使用中，已保留技能选择。请先关闭当前导演台。");
      return;
    }
    openDirector(nodeId, node.data, { canvasId });
    if (useDirectorStore.getState().readOnlyReason) {
      toast.warning("指定的导演台只读，无法使用小镜。已保留技能选择。");
    }
  }, [node, canvasId, nodeId, ticket, editor.canvasId, editor.readOnly]);
  return null;
}

type Snapshot = {
  /** 编辑器当前可写性与保存入口。 */
  editor: CanvasEditorApi;
  /** 已提交到视图的节点快照。 */
  nodes: FlowNode[];
};

function isDirector(node: Pick<FlowNode, "type" | "data">) {
  return node.type === "canvas" && "kind" in node.data && node.data.kind === "director";
}

/** ReactFlow、视图和协作乐观图的提交时机不同，三者一致才能判断是否确实需要建台。 */
function agreedDirectors({ editor, nodes }: Snapshot, beforeSave = false) {
  // 新节点已经提交到视图之后，协作适配器会在 saveNow() 中采集它，保存前不能等待乐观图先更新。
  const graph = beforeSave ? null : editor.graphAdapter.read();
  if (!beforeSave && !graph) return null;
  const ids = nodes.filter(isDirector).map((node) => node.id);
  for (const source of graph ? [editor.getNodes(), graph.nodes] : [editor.getNodes()]) {
    const directors = source.filter(
      (node) => node.type === "canvas" && node.data.kind === "director",
    );
    if (directors.length !== ids.length || directors.some((node) => !ids.includes(node.id)))
      return null;
  }
  return ids;
}

/** 只在小镜可用时挂载，撤权会立即卸载。保存完成后重新核对账号、画布、权限和实际节点。 */
function PrepareDirector({
  canvasId,
  nodeId,
  ticket,
  onReady,
}: Target & { onReady: (id: string) => void }) {
  const editor = useCanvasEditor();
  const nodes = useCanvasEditorNodes();
  const { viewportInitialized } = useReactFlow();
  const live = useRef<Snapshot | null>(null);
  const [retry, setRetry] = useState(0);
  useLayoutEffect(() => {
    live.current = { editor, nodes };
    return () => {
      live.current = null;
    };
  }, [editor, nodes]);
  useEffect(() => {
    if (!viewportInitialized) return;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    const retrySave = () =>
      toast.warning("导演台尚未保存，已保留技能选择。", {
        action: { label: "重试保存", onClick: () => setRetry((n) => n + 1) },
      });
    function current() {
      const snapshot = live.current;
      if (cancelled || !snapshot || readSkillDelivery(canvasId)?.id !== ticket) return null;
      const { editor } = snapshot;
      if (
        editor.canvasId !== canvasId ||
        editor.readOnly ||
        editor.graphAdapter.policy === "readonly"
      ) {
        toast.warning("当前画布只读，无法新建导演台。已保留技能选择。");
        return null;
      }
      if (
        editor.graphAdapter.localSync?.conflict ||
        (editor.session?.state.conflictCount ?? 0) > 0
      ) {
        toast.warning("画布有未解决的冲突，请处理后再选择导演台。已保留原草稿。");
        return null;
      }
      return snapshot;
    }
    function waitForCommit() {
      if (++attempts < 90) frame = requestAnimationFrame(prepare);
      else toast.warning("未能确认画布中的导演台，请刷新画布后重新选择。已保留原草稿。");
    }
    async function prepare() {
      const snapshot = current();
      const pending = readSkillDelivery(canvasId);
      if (
        !snapshot ||
        !pending?.delivery.createDirectorIfMissing ||
        pending.delivery.directorNodeId !== nodeId
      )
        return;
      const { editor, nodes } = snapshot;
      // ReactFlow 的视口就绪后，编辑器的 onInit 仍可能尚未执行，此时不能消耗新建授权。
      if (!editor.initialized) return waitForCommit();
      const ids = agreedDirectors(snapshot, pending.creationStarted);
      if (!ids) return waitForCommit();
      if (ids.length > 1) {
        toast.warning("画布中已有多个导演台，请返回技能广场选择要使用的导演台。");
        return;
      }
      if (useDirectorStore.getState().nodeId) {
        toast.warning("请先关闭当前导演台，已保留技能选择。");
        return;
      }
      if (!pending.creationStarted && !ids.length) {
        if (
          nodes.some((node) => node.id === nodeId) ||
          !updateDirectorDelivery(pending, "creating")
        ) {
          toast.warning("无法确认新导演台的编号，请返回技能广场重新选择。");
          return;
        }
        editor.createDirectorAtCenter(nodeId);
        return waitForCommit();
      }
      if (pending.creationStarted) {
        if (ids[0] !== nodeId) return waitForCommit();
        const saved = await editor.saveNow().catch(() => false);
        const latest = current();
        if (!latest) return;
        if (!saved) {
          retrySave();
          return;
        }
        const confirmed = agreedDirectors(latest);
        if (confirmed?.length !== 1 || confirmed[0] !== nodeId) {
          toast.warning("保存后导演台已发生变化，请返回技能广场重新选择。已保留原草稿。");
          return;
        }
      }
      const selected = ids[0];
      if (updateDirectorDelivery(pending, { nodeId: selected })) onReady(selected);
      else toast.warning("无法确认导演台，请返回技能广场重新选择。");
    }
    if (!supportsWebGL2()) {
      toast.warning(NO_WEBGL_MESSAGE);
      return;
    }
    frame = requestAnimationFrame(prepare);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [canvasId, nodeId, ticket, viewportInitialized, retry, onReady]);
  return null;
}
