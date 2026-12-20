import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useReactFlow, useStore } from "@xyflow/react";
import { toast } from "sonner";

import { uploadAsset } from "@/api/asset";
import { useNodeExtensions } from "@/components/canvas-editor/extensions";
import { useDirectorStore } from "@/store/director";
import type { CanvasEdge, CanvasNode, CanvasNodeData, DirectorScene } from "@/types";
import { sameValue } from "@/utils/canvas/graph-changes";
import { renderThumbnail } from "@/utils/director/render";
import { stageVisualsFromEditor } from "@/utils/director/stage-visuals";
import {
  editorContentKey,
  resolveEditorData,
  stage3DFromEditorScene,
} from "@/utils/stage3d/editor-scene";
import { STAGE3D_SAVE_LABELS, type Stage3DSaveStatus } from "@/utils/stage3d/session";

/** 停手多久才把场景写回节点（毫秒） */
const WRITE_DELAY = 500;
/** 单个舞台 JSON 上限（字节） */
const MAX_STAGE3D_BYTES = 256 * 1024;
const subscribeEmpty = () => () => {};

export type DirectorSaveStatus = Stage3DSaveStatus;
export { STAGE3D_SAVE_LABELS };

/** 只比较当前存储的舞台。已升级节点的旧 scene 是恢复副本，不再参与编辑。 */
function sameSource(before: CanvasNodeData | undefined, after: CanvasNodeData) {
  if (!before) return false;
  if (before.stage3d !== undefined || after.stage3d !== undefined)
    return (
      before.stage3d !== undefined &&
      after.stage3d !== undefined &&
      sameValue(before.stage3d, after.stage3d)
    );
  return sameValue(before.scene, after.scene);
}

function byteLength(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/**
 * 编辑器与导演台节点的同步。只写有效创作变化，旧 scene 作为恢复副本保留。
 * 小镜或其他协作者修改了舞台时，干净会话直接跟随，存在草稿则暂停写回，等用户处理。
 */
export function useDirectorSync(nodeId: string) {
  const { getNode, updateNodeData } = useReactFlow<CanvasNode, CanvasEdge>();
  const { beginSceneEdit, sceneEditing } = useNodeExtensions();
  const [sessionId] = useState(() => useDirectorStore.getState().sessionId);
  const editingGesture = useDirectorStore(
    (state) => state.gestureBase !== null || Object.keys(state.pending).length > 0,
  );
  const pendingScene = useSyncExternalStore(
    sceneEditing?.subscribe ?? subscribeEmpty,
    () => sceneEditing?.pending(nodeId) ?? false,
  );
  const received = useStore(
    (state) => state.nodeLookup.get(nodeId)?.data as CanvasNodeData | undefined,
  );
  const source = useRef<CanvasNodeData | undefined>(undefined);
  const origin = useRef<ReturnType<NonNullable<typeof beginSceneEdit>>>(undefined);
  const applyingRemote = useRef(false);
  const conflicted = useRef(false);
  const [status, setStatus] = useState<Stage3DSaveStatus>("confirmed");
  const timer = useRef<number | null>(null);
  const latest = useRef(false);
  const changed = useRef(false);
  /** 直到 ReactFlow 反映本次写入，若有另一份舞台抢先到达，仍视为本地修改未确认。 */
  const awaitingNode = useRef(false);

  const cancelWrite = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const pauseForConflict = useCallback(() => {
    cancelWrite();
    conflicted.current = true;
    setStatus("conflict");
  }, [cancelWrite]);

  const write = useCallback(() => {
    cancelWrite();
    const state = useDirectorStore.getState();
    if (
      state.sessionId !== sessionId ||
      state.nodeId !== nodeId ||
      !state.scene ||
      state.readOnlyReason ||
      conflicted.current
    )
      return;
    const scene = state.scene;
    const extras = state.extras;
    const key = editorContentKey(scene, extras);
    if (key === state.baselineEditorKey) {
      latest.current = false;
      setStatus("confirmed");
      return;
    }
    const base = state.baseStage3D;
    if (!base) {
      setStatus("failed");
      return;
    }
    const data = getNode(nodeId)?.data;
    if (!data || data.kind !== "director" || !sameSource(source.current, data)) {
      pauseForConflict();
      return;
    }
    const next = stage3DFromEditorScene(base, scene, extras);
    if (byteLength(next) > MAX_STAGE3D_BYTES) {
      setStatus("too-large");
      toast.error("场景超过 256KB 上限，未保存；请减少关键帧或道具", { id: "director-stage-size" });
      return;
    }
    try {
      origin.current?.(scene, next);
      /** ReactFlow 在下一次批处理时才执行更新，期间仍可能收到补丁。 */
      updateNodeData(nodeId, (node) =>
        node.data.kind === "director" && sameSource(data, node.data) ? { stage3d: next } : {},
      );
      source.current = { ...data, stage3d: next };
      awaitingNode.current = true;
      state.markSaved(next, key);
      latest.current = false;
      changed.current = true;
      setStatus("syncing");
    } catch (error) {
      setStatus("failed");
      toast.error(error instanceof Error ? error.message : "保存导演台失败", {
        id: "director-save-failed",
      });
    }
  }, [cancelWrite, getNode, nodeId, pauseForConflict, sessionId, updateNodeData]);

  const reconcile = useCallback(
    (discardDraft = false) => {
      const store = useDirectorStore.getState();
      const data = getNode(nodeId)?.data;
      if (
        !data ||
        data.kind !== "director" ||
        store.sessionId !== sessionId ||
        store.nodeId !== nodeId ||
        !store.scene ||
        store.gestureBase ||
        Object.keys(store.pending).length ||
        sceneEditing?.pending(nodeId)
      )
        return false;
      if (discardDraft && !conflicted.current) return false;
      if (!conflicted.current && sameSource(source.current, data)) {
        awaitingNode.current = false;
        if (!latest.current) {
          origin.current = beginSceneEdit?.(nodeId, data.scene, data.stage3d);
          setStatus("confirmed");
        }
        return false;
      }
      const resolved = resolveEditorData({
        scene: data.scene,
        stage3d: data.stage3d,
        readOnly: store.readOnlyReason === "shared",
      });
      const currentKey = editorContentKey(store.scene, store.extras);
      const receivedKey = editorContentKey(resolved.scene, resolved.extras);
      const localDirty = awaitingNode.current || currentKey !== store.baselineEditorKey;
      if (!discardDraft && localDirty && currentKey !== receivedKey) {
        pauseForConflict();
        return false;
      }
      cancelWrite();
      latest.current = false;
      conflicted.current = false;
      awaitingNode.current = false;
      const hadSource = source.current !== undefined;
      source.current = data;
      origin.current = beginSceneEdit?.(nodeId, data.scene, data.stage3d);
      setStatus("confirmed");
      /** 回执可能只规整了字段或补齐缩略图。此时不重置编辑器的撤销历史。 */
      if (!discardDraft && store.storedKind === resolved.kind && currentKey === receivedKey) {
        if (hadSource && resolved.base) {
          useDirectorStore.setState({ baseStage3D: resolved.base, baselineEditorKey: receivedKey });
        }
        return false;
      }
      const selected = [
        ...resolved.scene.characters,
        ...resolved.scene.props,
        ...resolved.scene.cameras,
      ].find((item) => item.id === store.selectedId);
      applyingRemote.current = true;
      try {
        useDirectorStore.setState({
          scene: resolved.scene,
          extras: resolved.extras,
          baseStage3D: resolved.base ?? null,
          storedKind: resolved.kind,
          editRule: resolved.rule,
          readOnlyReason: resolved.readOnlyReason,
          baselineEditorKey: receivedKey,
          past: [],
          pastExtras: [],
          future: [],
          futureExtras: [],
          pending: {},
          selectedId: selected?.id ?? null,
          selectedKey:
            selected &&
            store.selectedKey &&
            "keys" in selected &&
            selected.keys.some((key) => key.t === store.selectedKey?.t)
              ? store.selectedKey
              : null,
          t: Math.min(store.t, resolved.scene.duration),
        });
      } finally {
        applyingRemote.current = false;
      }
      changed.current = hadSource && resolved.kind === "v2" && currentKey !== receivedKey;
      return true;
    },
    [beginSceneEdit, cancelWrite, getNode, nodeId, pauseForConflict, sceneEditing, sessionId],
  );

  useEffect(() => {
    if (editingGesture || pendingScene || !received) return;
    /** 同一批次内 ReactFlow 和协作队列会分别通知，等二者都提交后读取最新节点。 */
    let active = true;
    queueMicrotask(() => {
      if (active) reconcile();
    });
    return () => {
      active = false;
    };
  }, [editingGesture, pendingScene, received, reconcile]);

  useEffect(
    () =>
      useDirectorStore.subscribe((state, prev) => {
        if (
          applyingRemote.current ||
          state.sessionId !== sessionId ||
          state.nodeId !== nodeId ||
          !state.scene ||
          state.readOnlyReason ||
          prev.nodeId !== nodeId
        )
          return;
        if (
          state.scene === prev.scene &&
          state.extras === prev.extras &&
          state.gestureBase === prev.gestureBase
        )
          return;
        cancelWrite();
        latest.current = editorContentKey(state.scene, state.extras) !== state.baselineEditorKey;
        if (conflicted.current) {
          if (!latest.current) reconcile();
          return;
        }
        setStatus(latest.current ? "local-draft" : "confirmed");
        if (latest.current && !state.gestureBase)
          timer.current = window.setTimeout(write, WRITE_DELAY);
      }),
    [cancelWrite, nodeId, reconcile, sessionId, write],
  );

  useEffect(
    () => () => {
      cancelWrite();
      if (latest.current) write();
    },
    [cancelWrite, write],
  );

  const finish = useCallback(
    (scene: DirectorScene) => {
      cancelWrite();
      if (latest.current) write();
      const state = useDirectorStore.getState();
      const expected = source.current?.stage3d;
      if (
        state.sessionId !== sessionId ||
        state.nodeId !== nodeId ||
        latest.current ||
        conflicted.current
      )
        return false;
      if (
        state.readOnlyReason ||
        !changed.current ||
        state.storedKind !== "v2" ||
        !expected ||
        typeof expected !== "object" ||
        !("version" in expected) ||
        expected.version !== 2
      )
        return true;
      /** 只补发起时那一版舞台的缩略图。用户可能已进入另一个导演台，绝不从新会话重建舞台。 */
      const visuals = stageVisualsFromEditor(state.extras, state.assetUrls);
      void (async () => {
        const blob = await renderThumbnail(scene, visuals);
        if (!blob) return;
        const asset = await uploadAsset(
          new File([blob], "director-thumb.jpg", { type: "image/jpeg" }),
        );
        const thumb = { assetId: asset.id, url: asset.url };
        updateNodeData(nodeId, (node) => {
          const current = useDirectorStore.getState();
          if (current.nodeId === nodeId && current.sessionId !== sessionId) return {};
          if (node.data.kind !== "director" || !sameValue(node.data.stage3d, expected)) return {};
          return { stage3d: { ...expected, thumb } };
        });
      })().catch(() => {});
      return true;
    },
    [cancelWrite, nodeId, sessionId, updateNodeData, write],
  );

  const restoreRemote = useCallback(() => reconcile(true), [reconcile]);
  return {
    status:
      pendingScene && (status === "confirmed" || status === "syncing")
        ? ("pending-sync" as const)
        : status,
    finish,
    restoreRemote,
  };
}
