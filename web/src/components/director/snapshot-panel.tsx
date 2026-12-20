import { useEffect, useMemo, useRef, useState } from "react";
import { useReactFlow, useStore } from "@xyflow/react";
import {
  Camera,
  Check,
  ImageOff,
  LoaderCircle,
  RefreshCw,
  Send,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useCanvasHistoryContext } from "@/hooks/use-canvas-history";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { CanvasEdge, CanvasNode, CanvasNodeData } from "@/types";
import { retryDirectorAsset } from "@/utils/director/runtime-visuals";
import {
  STAGE3D_MAX_SNAPSHOTS,
  buildSnapshotSendNodes,
  checkSnapshotQuota,
  remainingSnapshotSlots,
} from "@/utils/stage3d/snapshots";

import { removeSnapshotJob, retrySnapshotJob, startSnapshotJobs } from "./snapshot-jobs";

const BTN =
  "bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-xs outline-none focus-visible:ring-2 disabled:opacity-40";

/** 从画布节点里收集已经发送过的图片素材 ID */
function collectImageAssetIds(nodes: readonly CanvasNode[]): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes) {
    const data = node.data as CanvasNodeData | undefined;
    if (data?.kind === "image" && data.assetId) ids.add(data.assetId);
  }
  return ids;
}

/**
 * 右侧「快照」页（Phase 1B）：抓取当前机位或多机位批量抓取，保存只入列表并上传图片资产（不建画布节点）；
 * 发送所选才复用同一 assetId 建图片节点与来源线（一批一步撤销）；删除只移列表引用。
 * 抓取任务队列放在导演台会话 store 里，切到别的面板再回来仍保留进度、失败原因与重试文件。
 */
export function SnapshotPanel({ nodeId }: { nodeId: string }) {
  const scene = useDirectorStore((state) => state.scene);
  const snapshots = useDirectorStore((state) => state.extras.snapshots);
  const assetUrls = useDirectorStore((state) => state.assetUrls);
  const assetErrors = useDirectorStore((state) => state.assetErrors);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  const jobs = useDirectorStore((state) => state.snapshotJobs);
  const { getNode, getNodes, setNodes, setEdges } = useReactFlow<CanvasNode, CanvasEdge>();
  const history = useCanvasHistoryContext();

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const pendingSentRef = useRef<Set<string>>(new Set());

  // React Flow 原地更新 nodeLookup：派生出稳定的字符串键订阅，节点增删时可靠重渲染
  const sentAssetKey = useStore((state) =>
    [...collectImageAssetIds(state.nodes as CanvasNode[])].sort().join("|"),
  );
  const sentAssets = useMemo(
    () => new Set(sentAssetKey ? sentAssetKey.split("|") : []),
    [sentAssetKey],
  );
  useEffect(() => {
    if (pendingSentRef.current.size === 0) return;
    for (const assetId of [...pendingSentRef.current]) {
      if (sentAssets.has(assetId)) pendingSentRef.current.delete(assetId);
    }
  }, [sentAssets]);

  // 已删除的快照不参与选择/发送
  const liveSelection = new Set(
    [...selected].filter((id) => snapshots.some((item) => item.id === id)),
  );

  const busy = jobs.some((job) => job.status !== "failed");
  const remaining = remainingSnapshotSlots(snapshots);
  const cameras = scene?.cameras ?? [];
  const activeCamera = cameras.find((camera) => camera.id === scene?.activeCameraId);
  const quotaOne = checkSnapshotQuota(snapshots, 1);
  const quotaAll = checkSnapshotQuota(snapshots, cameras.length);

  const captureCurrent = () => {
    if (!activeCamera) return;
    if (!quotaOne.ok) {
      toast.error(quotaOne.message);
      return;
    }
    const t = useDirectorStore.getState().t;
    startSnapshotJobs([{ cameraId: activeCamera.id, cameraLabel: activeCamera.name, time: t }]);
  };

  const captureAll = () => {
    if (cameras.length === 0) {
      toast("还没有机位");
      return;
    }
    if (!quotaAll.ok) {
      toast.error(quotaAll.message);
      return;
    }
    const t = useDirectorStore.getState().t;
    startSnapshotJobs(
      cameras.map((camera) => ({ cameraId: camera.id, cameraLabel: camera.name, time: t })),
    );
  };

  const unsent = snapshots.filter((item) => !sentAssets.has(item.assetId));
  const selectedUnsent = unsent.filter((item) => liveSelection.has(item.id));
  const selectedAvailable = selectedUnsent.filter((item) => !!assetUrls[item.assetId]);
  const allSelected = unsent.length > 0 && selectedUnsent.length === unsent.length;

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(unsent.map((item) => item.id)));

  /** 发送所选快照：复用已有 assetId 建图片节点与来源线，一批合并为一步画布撤销 */
  const send = (ids: string[]) => {
    const store = useDirectorStore.getState();
    const alreadySent = collectImageAssetIds(getNodes());
    for (const assetId of pendingSentRef.current) alreadySent.add(assetId);
    const targets = store.extras.snapshots.filter(
      (item) => ids.includes(item.id) && !alreadySent.has(item.assetId),
    );
    if (targets.length === 0) {
      toast("所选快照已发送过，不会重复建节点");
      return;
    }
    const available = targets.filter((item) => !!store.assetUrls[item.assetId]);
    if (available.length === 0) {
      toast.error("快照图片素材不可用，请先重试加载后再发送");
      return;
    }
    if (available.length < targets.length) {
      toast.warning(`有 ${targets.length - available.length} 张快照图片素材不可用，已跳过发送`);
    }
    const source = getNode(nodeId);
    if (!source) {
      toast("导演台节点已不存在，无法发送快照");
      return;
    }
    const built = buildSnapshotSendNodes({
      source,
      nodes: getNodes(),
      snapshots: available,
      assetUrls: store.assetUrls,
      assetDimensions: store.assetDimensions,
    });
    if (built.nodes.length === 0) return;
    for (const node of built.nodes) {
      if (node.data.assetId) pendingSentRef.current.add(node.data.assetId);
    }
    history?.record();
    setNodes((nodes) => [...nodes, ...built.nodes]);
    setEdges((edges) => [...edges, ...built.edges]);
    setSelected(new Set());
    toast.success(`已发送 ${built.nodes.length} 张快照到画布`);
  };

  const removeSnapshot = (id: string) => {
    const store = useDirectorStore.getState();
    store.updateExtras({
      snapshots: store.extras.snapshots.filter((item) => item.id !== id),
    });
  };

  return (
    <div className="min-w-0 space-y-3 pt-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-[11px] tabular-nums">
          快照 {snapshots.length}/{STAGE3D_MAX_SNAPSHOTS}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={readOnly || busy || !activeCamera || !quotaOne.ok}
            title={
              readOnly
                ? "当前为只读，不能保存快照"
                : !activeCamera
                  ? "先选中一台机位"
                  : !quotaOne.ok
                    ? quotaOne.message
                    : "抓取当前机位一帧并保存到快照列表（不建画布节点）"
            }
            onClick={captureCurrent}
            className={BTN}
          >
            {busy ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Camera className="size-3.5" />
            )}
            抓取当前机位
          </button>
          <button
            type="button"
            disabled={readOnly || busy || cameras.length === 0 || !quotaAll.ok}
            title={
              readOnly
                ? "当前为只读，不能保存快照"
                : cameras.length === 0
                  ? "还没有机位"
                  : !quotaAll.ok
                    ? quotaAll.message
                    : "抓取全部机位各一帧；名额不足时整批拒绝"
            }
            onClick={captureAll}
            className={BTN}
          >
            抓取全部
          </button>
        </div>
      </div>
      <p className="text-muted-foreground text-[11px] leading-relaxed">
        抓取只保存到导演台快照列表并复用现有图片上传；不会自动在画布建节点。剩余名额{" "}
        <span className="tabular-nums">{remaining}</span>。
      </p>

      {jobs.length > 0 && (
        <ul className="space-y-1.5" aria-label="快照抓取任务">
          {jobs.map((job) => (
            <li
              key={job.id}
              className="border-border bg-muted/30 flex items-start gap-2 rounded-md border px-2 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{job.cameraLabel}</span>
                <span
                  className={cn(
                    "mt-0.5 block text-[11px]",
                    job.status === "failed" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {job.status === "capturing"
                    ? `正在抓取 ${job.time.toFixed(2)}s…`
                    : job.status === "uploading"
                      ? "正在上传图片资产…"
                      : (job.error ?? "保存失败")}
                </span>
              </span>
              {job.status === "failed" && (
                <>
                  <button
                    type="button"
                    disabled={readOnly}
                    title="只重试这一项，已保存的快照不重复上传"
                    onClick={() => retrySnapshotJob(job.id)}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] outline-none focus-visible:ring-2 disabled:opacity-40"
                  >
                    <RefreshCw className="size-3" />
                    重试
                  </button>
                  <button
                    type="button"
                    title="移除这条失败记录"
                    aria-label="移除失败记录"
                    onClick={() => removeSnapshotJob(job.id)}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-2"
                  >
                    <X className="size-3.5" />
                  </button>
                </>
              )}
              {(job.status === "capturing" || job.status === "uploading") && (
                <LoaderCircle className="text-muted-foreground mt-0.5 size-3.5 animate-spin" />
              )}
            </li>
          ))}
        </ul>
      )}

      {snapshots.length === 0 ? (
        <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-6 text-center text-xs leading-relaxed">
          还没有快照。
          <br />
          调整好机位与画面后点「抓取当前机位」。
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <label className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={allSelected}
                disabled={readOnly || unsent.length === 0}
                onChange={toggleAll}
                className="accent-foreground"
              />
              全选未发送
            </label>
            <span className="text-muted-foreground text-[11px] tabular-nums">
              已选 {selectedUnsent.length}
            </span>
            <button
              type="button"
              disabled={readOnly || selectedUnsent.length === 0 || selectedAvailable.length === 0}
              title={
                readOnly
                  ? "当前为只读，不能发送快照"
                  : selectedUnsent.length === 0
                    ? "先勾选要发送到画布的快照"
                    : selectedAvailable.length === 0
                      ? "所选快照的图片素材地址不可用，请先重试加载"
                      : selectedAvailable.length < selectedUnsent.length
                        ? `有 ${selectedUnsent.length - selectedAvailable.length} 张图片素材不可用，不会发送`
                        : "复用已保存的图片资产建图片节点与来源线（一步撤销）"
              }
              onClick={() => send(selectedUnsent.map((item) => item.id))}
              className={cn(BTN, "ml-auto")}
            >
              <Send className="size-3.5" />
              发送所选（{selectedAvailable.length}）
            </button>
          </div>

          <ul className="space-y-2" aria-label="快照列表">
            {snapshots.map((snapshot) => {
              const sent = sentAssets.has(snapshot.assetId);
              const url = assetUrls[snapshot.assetId];
              const assetError =
                assetErrors[snapshot.assetId] ?? (!url ? "图片素材暂不可用" : null);
              const checked = liveSelection.has(snapshot.id);
              const camera = cameras.find((item) => item.id === snapshot.cameraId);
              return (
                <li
                  key={snapshot.id}
                  className="border-border bg-card hover:border-foreground/20 rounded-lg border p-2"
                >
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      aria-label={`选择快照 ${snapshot.label}`}
                      checked={checked}
                      disabled={readOnly || sent}
                      onChange={() => toggleSelected(snapshot.id)}
                      className="accent-foreground mt-0.5"
                    />
                    <div className="bg-muted/60 relative aspect-video w-20 shrink-0 overflow-hidden rounded">
                      {url ? (
                        <img src={url} alt="" className="size-full object-cover" />
                      ) : (
                        <span className="text-muted-foreground grid size-full place-items-center">
                          <ImageOff className="size-4" />
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{snapshot.label}</span>
                        {sent && (
                          <span className="bg-muted text-muted-foreground inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-[10px]">
                            <Check className="size-2.5" />
                            已发送
                          </span>
                        )}
                      </div>
                      <div className="text-muted-foreground mt-0.5 text-[11px] tabular-nums">
                        {camera?.name ?? "机位已删除"} ·{" "}
                        {new Date(snapshot.createdAt).toLocaleString()}
                      </div>
                      {assetError && (
                        <div className="text-status-running mt-1 flex items-center gap-1 text-[11px]">
                          <TriangleAlert className="size-3 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{assetError}</span>
                          <button
                            type="button"
                            title="重新加载图片素材"
                            onClick={() => retryDirectorAsset(snapshot.assetId)}
                            className="hover:bg-muted focus-visible:ring-ring inline-flex h-5 shrink-0 items-center gap-0.5 rounded px-1 outline-none focus-visible:ring-2"
                          >
                            <RefreshCw className="size-3" />
                            重试
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!sent && (
                        <button
                          type="button"
                          disabled={readOnly || !url}
                          title={
                            readOnly
                              ? "当前为只读，不能发送快照"
                              : !url
                                ? "图片素材地址不可用，请先重试加载"
                                : "发送这张快照到画布"
                          }
                          aria-label={`发送 ${snapshot.label} 到画布`}
                          onClick={() => send([snapshot.id])}
                          className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-2 disabled:opacity-40"
                        >
                          <Send className="size-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={readOnly}
                        title={
                          readOnly
                            ? "当前为只读，不能删除快照"
                            : "从快照列表移除；已发送到画布的图片节点不受影响"
                        }
                        aria-label={`删除快照 ${snapshot.label}`}
                        onClick={() => removeSnapshot(snapshot.id)}
                        className="text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-2 disabled:opacity-40"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
