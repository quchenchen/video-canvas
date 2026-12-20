import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useReactFlow } from "@xyflow/react";
import { X } from "lucide-react";
import { toast } from "sonner";

import { UPLOAD_SIZE_LIMIT } from "@/constants/canvas";
import { useCanvasHistoryContext } from "@/hooks/use-canvas-history";
import { DURATION, EASE_OUT, TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { CanvasEdge, CanvasNode, DirectorScene } from "@/types";
import { buildDirectorExportNodes, type DirectorExportItem } from "@/utils/canvas/director-export";
import { uploadRunner } from "@/utils/canvas/upload-runner";
import {
  aspectLabel,
  aspectRatioOf,
  exportCameras,
  exportFileName,
  exportSize,
  resolveExportSelection,
  type CameraExportResult,
  type DirectorExportMode,
  type ExportResolution,
} from "@/utils/director/export";
import {
  unsupportedExportMessage,
  canExportVideo,
  createExportEngine,
} from "@/utils/director/export-engine";
import { prepareDirectorExport } from "@/utils/director/export-session";
import { blockOnPendingPose } from "@/utils/director/pending-guard";
import { frameCount } from "@/utils/director/scene";
import { cameraMovePoseAtFrame } from "@/utils/stage3d/camera-bridge";

/** 码率粗估（字节 / 像素 / 秒），只用来显示「预计大小」 */
const BYTES_PER_PIXEL_SECOND = 0.45;

type Phase = "idle" | "running" | "done";

/**
 * 导出对话框（设计稿 docs/design/3D导演台 §6.6）：选机位、分辨率、要不要首帧图，
 * 逐帧离线渲染编码，完成后在导演台右侧建视频 / 首帧图节点并上传。
 * 画在编辑器里面（不走 Portal），跟着编辑器的深色主题；导出中锁住，只能取消。
 */
export function DirectorExportDialog({
  nodeId,
  onClose,
  onBackToCanvas,
}: {
  nodeId: string;
  onClose: () => void;
  onBackToCanvas: () => void;
}) {
  const { getNode, getNodes, setNodes, setEdges, updateNodeData } = useReactFlow<
    CanvasNode,
    CanvasEdge
  >();
  const history = useCanvasHistoryContext();
  const scene = useDirectorStore((state) => state.scene);
  const extras = useDirectorStore((state) => state.extras);
  const [cameraIds, setCameraIds] = useState<string[]>(() =>
    scene?.activeCameraId ? [scene.activeCameraId] : scene?.cameras[0] ? [scene.cameras[0].id] : [],
  );
  const [resolution, setResolution] = useState<ExportResolution>("720p");
  const [withFirstFrame, setWithFirstFrame] = useState(true);
  const [exportMode, setExportMode] = useState<DirectorExportMode>("tracks");
  const [supported, setSupported] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [preparing, setPreparing] = useState(false);
  /** 每个机位渲染到第几帧 */
  const [progress, setProgress] = useState<Record<string, number>>({});
  /** 失败的机位和原因，可以单独重试 */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [exported, setExported] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    let alive = true;
    void canExportVideo().then((ok) => alive && setSupported(ok));
    return () => {
      alive = false;
    };
  }, []);
  // 编辑器被关掉（删节点、保存冲突、离开画布）时中止还在跑的导出
  useEffect(() => () => controller.current?.abort(), []);

  if (!scene) return null;
  const running = phase === "running";
  const total = frameCount(scene.duration);
  const startCamera = scene.cameras.find((c) => c.id === extras.startCameraId);
  const endCamera = scene.cameras.find((c) => c.id === extras.endCameraId);
  const moveReady = !!startCamera && !!endCamera && startCamera.id !== endCamera.id;
  const effectiveMode: DirectorExportMode = exportMode === "move" && moveReady ? "move" : "tracks";
  const moveSelected = effectiveMode === "move";
  const selection = resolveExportSelection({
    mode: effectiveMode,
    selectedCameraIds: cameraIds,
    cameras: scene.cameras,
    startCameraId: extras.startCameraId,
    endCameraId: extras.endCameraId,
  });
  const effectiveIds = selection.ok ? selection.cameraIds : [];
  const pendingIds = effectiveIds.filter((id) => progress[id] === undefined || errors[id]);
  const chosen = scene.cameras.filter((c) => effectiveIds.includes(c.id));
  const estimateMb = chosen.reduce((sum, camera) => {
    const { width, height } = exportSize(camera.aspect, resolution);
    return sum + (width * height * BYTES_PER_PIXEL_SECOND * scene.duration) / 1024 / 1024;
  }, 0);

  /** 成功的导出物放回画布：记一步画布撤销，建节点和来源线，交给上传流程 */
  const place = (snapshot: DirectorScene, results: Extract<CameraExportResult, { ok: true }>[]) => {
    const source = getNode(nodeId);
    if (!source) {
      toast("导演台节点已不存在，导出结果没有放回画布");
      return 0;
    }
    const files: File[] = [];
    const items: DirectorExportItem[] = [];
    for (const result of results) {
      const camera = snapshot.cameras.find((c) => c.id === result.cameraId)!;
      const aspect = aspectRatioOf(camera.aspect);
      const video = exportFileName(source.data.label, camera.name, "mp4");
      items.push({ kind: "video", cameraName: camera.name, aspect, fileName: video });
      files.push(new File([result.video], video, { type: "video/mp4" }));
      if (result.firstFrame) {
        const image = exportFileName(`${source.data.label}_首帧`, camera.name, "png");
        items.push({ kind: "image", cameraName: camera.name, aspect, fileName: image });
        files.push(new File([result.firstFrame], image, { type: "image/png" }));
      }
    }
    history?.record();
    const built = buildDirectorExportNodes({ source, nodes: getNodes(), items });
    setNodes((nodes) => [...nodes, ...built.nodes]);
    setEdges((edges) => [...edges, ...built.edges]);
    built.nodes.forEach((node, index) => {
      void uploadRunner
        .start(node.id, files[index], (id, patch) => updateNodeData(id, patch))
        .then((outcome) => {
          if (outcome === "failed") toast.error(`「${node.data.label}」上传失败，可以在节点上重试`);
        });
    });
    return results.length;
  };

  const run = async (ids: string[], mode: DirectorExportMode = effectiveMode) => {
    if (blockOnPendingPose() || busyRef.current) return;
    busyRef.current = true;
    setPreparing(true);
    try {
      // 先等背景/GLB 地址解析完成，再固定场景、运镜配置、视觉设置与资产地址
      const prepared = await prepareDirectorExport();
      if (!prepared.ok) {
        if (prepared.reason === "assets") {
          toast.error("背景图或 GLB 素材地址加载失败，请先在场景/物体面板重试后再导出");
        }
        return;
      }
      const input = prepared.input;
      if (useDirectorStore.getState().sessionId !== input.sessionId) return;
      const selected = resolveExportSelection({
        mode,
        selectedCameraIds: ids,
        cameras: input.scene.cameras,
        startCameraId: input.extras.startCameraId,
        endCameraId: input.extras.endCameraId,
      });
      if (!selected.ok) {
        toast.error(selected.message);
        return;
      }
      if (selected.cameraIds.length === 0) return;
      const abort = new AbortController();
      controller.current = abort;
      setPhase("running");
      useDirectorStore.getState().setExporting(true);
      setProgress((prev) => ({
        ...prev,
        ...Object.fromEntries(selected.cameraIds.map((id) => [id, 0])),
      }));
      setErrors((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id]) => !selected.cameraIds.includes(id))),
      );
      try {
        const results = await exportCameras(
          {
            scene: input.scene,
            cameraIds: selected.cameraIds,
            resolution,
            withFirstFrame,
            signal: abort.signal,
            cameraPoseAt: selected.useMove
              ? (cameraId, _t, frame) =>
                  frame === undefined
                    ? undefined
                    : cameraMovePoseAtFrame(input.stage3d, cameraId, frame)
              : undefined,
            visuals: input.visuals,
            onProgress: (id, done) => setProgress((prev) => ({ ...prev, [id]: done })),
          },
          createExportEngine(),
        );
        const ok: Extract<CameraExportResult, { ok: true }>[] = [];
        const failed: Record<string, string> = {};
        for (const result of results) {
          if (!result.ok) failed[result.cameraId] = result.error;
          else if (result.video.size > UPLOAD_SIZE_LIMIT.video) {
            failed[result.cameraId] = "视频超过上传大小上限，请降低分辨率或缩短时长";
          } else ok.push(result);
        }
        const placed = ok.length ? place(input.scene, ok) : 0;
        setExported((n) => n + placed);
        setErrors((prev) => ({ ...prev, ...failed }));
        const failures = Object.keys(failed).length;
        if (placed)
          toast.success(
            `已导出 ${placed} 段视频到画布${failures ? `，${failures} 个机位失败` : ""}`,
          );
        else if (failures) toast.error("导出失败，可以重试失败的机位");
        setPhase(failures ? "idle" : "done");
      } catch (error) {
        if ((error as Error)?.name !== "AbortError") throw error;
        toast("已取消导出，已编码的内容已丢弃");
        setProgress({});
        setPhase("idle");
      } finally {
        controller.current = null;
        useDirectorStore.getState().setExporting(false);
      }
    } finally {
      busyRef.current = false;
      setPreparing(false);
    }
  };

  const toggleCamera = (id: string) =>
    setCameraIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const locked = running || phase === "done";
  const controlsLocked = locked || preparing;
  const blocked =
    supported === false
      ? unsupportedExportMessage()
      : effectiveMode === "move" && !selection.ok
        ? selection.message
        : chosen.length === 0
          ? "至少选一台机位"
          : null;

  return (
    <div className="absolute inset-0 z-30 grid place-items-center bg-black/50 p-4">
      <motion.div
        role="dialog"
        aria-modal
        aria-label="导出运镜预览视频"
        initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: DURATION.slow, ease: EASE_OUT }}
        className="bg-card border-border text-foreground flex max-h-[min(88svh,calc(100dvh-32px))] w-[520px] max-w-[calc(100%-32px)] flex-col rounded-xl border p-5 shadow-xl"
      >
        <div className="flex items-center">
          <h3 className="text-base font-semibold">导出运镜预览视频</h3>
          {!running && (
            <button
              type="button"
              title="关闭"
              onClick={onClose}
              className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring ml-auto inline-flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-2"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
            每个机位导出一段 MP4（H.264，24fps，{scene.duration.toFixed(1)}s，{total}{" "}
            帧），画面不带标签、网格和控件。 完成后在画布上导演台右侧新建节点并上传。
          </p>
          {moveReady && (
            <div className="mt-3 space-y-1.5">
              <div className="text-xs font-medium">导出方式</div>
              <div
                role="radiogroup"
                aria-label="导出方式"
                className="border-border bg-background inline-flex rounded-md border p-0.5 text-xs"
              >
                {(
                  [
                    { id: "tracks" as const, label: "各机位原轨道" },
                    { id: "move" as const, label: `A→B 运镜（仅导出 ${startCamera!.name}）` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={effectiveMode === item.id}
                    disabled={controlsLocked}
                    onClick={() => setExportMode(item.id)}
                    className={cn(
                      "focus-visible:ring-ring h-7 rounded px-2.5 outline-none focus-visible:ring-2 disabled:opacity-40",
                      effectiveMode === item.id
                        ? "bg-muted text-foreground font-medium"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {startCamera && (
            <p className="text-muted-foreground mt-1.5 text-[11px] leading-relaxed">
              {moveReady ? (
                effectiveMode === "move" ? (
                  <>
                    A→B 运镜：<span className="text-foreground">{startCamera.name}</span> →{" "}
                    <span className="text-foreground">{endCamera!.name}</span>{" "}
                    只输出一段视频，画幅取 A（
                    {aspectLabel(startCamera.aspect)}）、时长沿用场景（
                    {scene.duration.toFixed(1)}s）；末帧抵达 B，人物按各自轨道继续移动。
                  </>
                ) : (
                  "原轨道模式：各勾选机位按自身关键帧轨道分别导出，不套用 A→B 运镜。"
                )
              ) : (
                "A→B 运镜缺少有效的起止机位，本次仅按各机位原轨道导出。"
              )}
            </p>
          )}

          <div className="mt-4 text-xs font-medium">机位</div>
          <div className="mt-1.5 space-y-1.5">
            {scene.cameras.map((camera) => {
              const on = moveSelected
                ? camera.id === startCamera?.id
                : cameraIds.includes(camera.id);
              const cameraLocked =
                controlsLocked || (moveSelected && camera.id !== startCamera?.id);
              const done = progress[camera.id];
              const error = errors[camera.id];
              const { width, height } = exportSize(camera.aspect, resolution);
              return (
                <label
                  key={camera.id}
                  className={cn(
                    "border-border flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs",
                    on && "border-foreground/40",
                    !cameraLocked && "cursor-pointer",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={cameraLocked}
                    title={
                      moveSelected && camera.id !== startCamera?.id
                        ? "A→B 模式只导出起点 A；其余机位请切回「各机位原轨道」"
                        : undefined
                    }
                    onChange={() => {
                      if (!moveSelected) toggleCamera(camera.id);
                    }}
                    className="accent-foreground"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{camera.name}</span>
                    {moveSelected && camera.id === startCamera?.id && (
                      <span
                        className="bg-muted text-foreground ml-1.5 rounded px-1 py-0.5 text-[10px]"
                        title={`A→B 运镜到 ${endCamera!.name}`}
                      >
                        A→B → {endCamera!.name}
                      </span>
                    )}
                    <span className="text-muted-foreground ml-2 tabular-nums">
                      {aspectLabel(camera.aspect)} · {width}×{height} ·{" "}
                      {moveSelected && camera.id === startCamera?.id
                        ? `A→B 运镜（起点 A）`
                        : camera.keys.length
                          ? `${camera.keys.length} 个关键帧`
                          : "固定机位"}
                    </span>
                    {done !== undefined && (
                      <span className="mt-1.5 block">
                        <span className="bg-muted block h-1.5 overflow-hidden rounded-full">
                          <span
                            className={cn(
                              "block h-full",
                              error ? "bg-destructive" : "bg-foreground",
                            )}
                            style={{ width: `${(done / total) * 100}%` }}
                          />
                        </span>
                        <span
                          className={cn(
                            "mt-1 block tabular-nums",
                            error ? "text-destructive" : "text-muted-foreground",
                          )}
                        >
                          {error ?? (done >= total ? "完成" : `渲染 ${done}/${total} 帧`)}
                        </span>
                      </span>
                    )}
                  </span>
                  {error && !running && !preparing && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.preventDefault();
                        void run([camera.id], effectiveMode);
                      }}
                      className="bg-muted hover:bg-muted/70 h-7 shrink-0 rounded-md px-2.5"
                    >
                      重试该机位
                    </button>
                  )}
                </label>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-4 text-xs">
            <span className="font-medium">分辨率</span>
            {(["720p", "1080p"] as const).map((value) => (
              <label key={value} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="director-resolution"
                  checked={resolution === value}
                  disabled={controlsLocked}
                  onChange={() => setResolution(value)}
                  className="accent-foreground"
                />
                {value}
              </label>
            ))}
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={withFirstFrame}
                disabled={controlsLocked}
                onChange={(event) => setWithFirstFrame(event.target.checked)}
                className="accent-foreground"
              />
              同时导出首帧图
            </label>
          </div>

          <p className="text-muted-foreground mt-3 text-[11px] tabular-nums">
            {supported === false
              ? unsupportedExportMessage()
              : running
                ? "导出中，请保持页面在前台"
                : `预计约 ${estimateMb.toFixed(1)}MB（粗估）· 逐帧离线渲染，不依赖实时播放`}
          </p>
        </div>

        <div className="mt-4 flex shrink-0 justify-end gap-2">
          {running ? (
            <DialogButton onClick={() => controller.current?.abort()}>取消导出</DialogButton>
          ) : phase === "done" ? (
            <>
              <DialogButton onClick={onBackToCanvas}>回到画布查看</DialogButton>
              <DialogButton primary onClick={onClose}>
                继续编辑
              </DialogButton>
            </>
          ) : (
            <>
              <DialogButton onClick={onClose}>{exported ? "完成" : "取消"}</DialogButton>
              <DialogButton
                primary
                disabled={!!blocked || supported === null || preparing}
                title={blocked ?? undefined}
                onClick={() => void run(pendingIds, effectiveMode)}
              >
                {preparing ? "准备导出…" : `开始导出（${chosen.length}）`}
              </DialogButton>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}

function DialogButton({
  primary,
  disabled,
  title,
  onClick,
  children,
}: {
  primary?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <motion.button
      type="button"
      whileTap={disabled ? undefined : TAP}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "focus-visible:ring-ring h-8 rounded-md px-3 text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-40",
        primary
          ? "bg-primary text-primary-foreground hover:bg-primary/85"
          : "bg-muted hover:bg-muted/70",
      )}
    >
      {children}
    </motion.button>
  );
}
