import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Camera,
  ChevronDown,
  Columns2,
  LoaderCircle,
  PictureInPicture2,
  Plus,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { CameraPose, DirectorCamera } from "@/types";
import { ensureDirectorVisualAssetUrls } from "@/utils/director/asset-urls";
import { captureDirectorFrame } from "@/utils/director/capture";
import { aspectRatioOf, aspectLabel } from "@/utils/director/export";
import { fitFrame } from "@/utils/director/layout";
import { floatingPreviewLayout } from "@/utils/director/preview-layout";
import { poseLookupAt } from "@/utils/director/sample";
import { createShotRenderer } from "@/utils/director/render";
import { canAdd, limitMessage } from "@/utils/director/scene";
import { runtimeStageVisuals } from "@/utils/director/runtime-visuals";
import { cameraMoveFrameAt, cameraPoseFrom3D, hasCameraMove } from "@/utils/stage3d/camera-bridge";

/** 没有场景时的机位列表；用常量，选择器每次返回同一个引用 */
const NO_CAMERAS: DirectorCamera[] = [];

/** 分栏时画面四周留的空白（像素） */
const SPLIT_PADDING = 16;

/**
 * 机位取景画面：当前机位的实时画面，和导出画面一致（同画幅、同视场角、不带网格和标签）。
 * 顶部切换机位、新建机位、临时试拍；右上角在两种摆法间切换：
 * 浮窗（视口右下角的小窗）和左右分栏（右半边整块是机位画面，画面按画幅居中放大）。
 * 两种摆法是同一棵元素树、只换样式，所以切换时渲染器不重建。
 * 临时试拍只存在本次会话内存里：不写入 snapshots、不上传、发送或刷新/关闭即丢。
 */
export function DirectorPreview({ splitDisabled = false }: { splitDisabled?: boolean }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const shotRef = useRef<ReturnType<typeof createShotRenderer> | null>(null);
  const splitPref = useDirectorStore((state) => state.previewSplit);
  const split = splitPref && !splitDisabled;
  const splitShare = useDirectorStore((state) => state.panels.split);
  /** 分栏时画面区的大小（含留白） */
  const [box, setBox] = useState({ width: 0, height: 0 });
  const cameras = useDirectorStore((state) => state.scene?.cameras ?? NO_CAMERAS);
  const activeId = useDirectorStore((state) => state.scene?.activeCameraId ?? "");
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  const canAddCamera = useDirectorStore(
    (state) => !!state.scene && !state.readOnlyReason && canAdd(state.scene, "camera"),
  );
  const active = cameras.find((c) => c.id === activeId);
  const fov = useDirectorStore((state) => {
    const scene = state.scene;
    const camera = scene?.cameras.find((c) => c.id === scene.activeCameraId);
    if (!camera) return 0;
    if (hasCameraMove(state.extras, camera.id)) {
      const frame = cameraMoveFrameAt(state.currentStage3D(), camera.id, state.t);
      if (frame) return Math.round(frame.camera.fov);
    }
    return Math.round((state.poseOf(camera.id) as CameraPose | undefined)?.fov ?? camera.fov);
  });
  const moveActive = useDirectorStore((state) => {
    const scene = state.scene;
    return (
      !!scene &&
      !!state.extras.startCameraId &&
      !!state.extras.endCameraId &&
      scene.activeCameraId === state.extras.startCameraId
    );
  });
  const t = useDirectorStore((state) => state.t);
  const tempCapture = useDirectorStore((state) => state.tempCapture);
  const [capturing, setCapturing] = useState(false);
  const tempRef = useRef(tempCapture);
  useEffect(() => {
    tempRef.current = tempCapture;
  }, [tempCapture]);

  const [area, setArea] = useState({ width: 0, height: 0 });
  const [preference, setPreference] = useState<{ compact: boolean; collapsed: boolean } | null>(
    null,
  );
  const ratio = active ? aspectRatioOf(active.aspect) : 16 / 9;
  const floating = floatingPreviewLayout(area, ratio, !!tempCapture);
  const { compact } = floating;
  const collapsed = !split && (preference?.compact === compact ? preference.collapsed : compact);
  const hasActive = !!active && !collapsed;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const togglePreview = () => {
    returnFocus.current = true;
    setPreference({ compact, collapsed: !collapsed });
  };
  // 只有主动切换浮窗时才移交焦点，侧栏收缩不应抢走小镜输入焦点。
  useLayoutEffect(() => {
    if (!returnFocus.current) return;
    returnFocus.current = false;
    toggleRef.current?.focus({ preventScroll: true });
  }, [collapsed]);
  const { width, height } = split
    ? fitFrame(box.width - SPLIT_PADDING * 2, box.height - SPLIT_PADDING * 2, ratio)
    : floating.frame;

  // 侧栏和时间轴不会触发 window.resize，直接观察主视口。
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const measure = () => setArea({ width: layer.clientWidth, height: layer.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  // 分栏时量画面区的大小，窗口、窗格变化时跟着变
  useEffect(() => {
    const body = bodyRef.current;
    if (!split || !body) return;
    const measure = () => setBox({ width: body.clientWidth, height: body.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [split, hasActive]);

  // 自己的离屏渲染器，每帧按编辑器状态出一张图（带着临时姿态、拖动中的机位与场景灯光/背景）。
  // 仅在展开且有机位时渲染，收起就停止逐帧绘制。切换分栏只调整尺寸。
  // 拖动机位时机位对象每帧都是新的，不能拿它当依赖
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !hasActive) return;
    const shot = createShotRenderer();
    shotRef.current = shot;
    host.appendChild(shot.canvas);
    let frame = 0;
    const draw = () => {
      const state = useDirectorStore.getState();
      const camera = state.scene?.cameras.find((c) => c.id === state.scene?.activeCameraId);
      if (state.scene && camera) {
        // A→B 模式且当前看的是起点 A：相机与人物按同一运镜帧时间采样，并保留未记录的临时姿态
        const frame = hasCameraMove(state.extras, camera.id)
          ? cameraMoveFrameAt(state.currentStage3D(), camera.id, state.t)
          : undefined;
        if (frame) {
          shot.renderPose(
            state.scene,
            poseLookupAt(state.scene, frame.time, state.pending),
            cameraPoseFrom3D(frame.camera),
            runtimeStageVisuals(state),
          );
        } else {
          const pose = (state.poseOf(camera.id) ?? camera) as CameraPose;
          shot.renderPose(state.scene, state.poseOf, pose, runtimeStageVisuals(state));
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      shotRef.current = null;
      shot.canvas.remove();
      shot.dispose();
    };
  }, [hasActive]);

  // 关闭编辑器/卸载时把临时试拍的预览地址释放掉（不持久化，刷新即丢）
  useEffect(
    () => () => {
      if (tempRef.current) URL.revokeObjectURL(tempRef.current.url);
    },
    [],
  );

  useEffect(() => {
    const shot = shotRef.current;
    if (!shot || !(width > 0)) return;
    shot.canvas.style.width = `${width}px`;
    shot.canvas.style.height = `${height}px`;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    shot.setSize(Math.round(width * dpr), Math.round(height * dpr));
  }, [hasActive, height, width]);

  const capture = async () => {
    const sessionId = useDirectorStore.getState().sessionId;
    setCapturing(true);
    try {
      const ready = await ensureDirectorVisualAssetUrls();
      const state = useDirectorStore.getState();
      if (state.sessionId !== sessionId) return;
      if (!ready.ok) {
        toast.error("背景图或 GLB 素材地址加载失败，请先在对应面板重试后再试拍");
        return;
      }
      const scene = state.scene;
      const camera = scene?.cameras.find((c) => c.id === scene.activeCameraId);
      if (!scene || !camera) return;
      const frame = hasCameraMove(state.extras, camera.id)
        ? cameraMoveFrameAt(state.currentStage3D(), camera.id, state.t)
        : undefined;
      const pose = frame
        ? cameraPoseFrom3D(frame.camera)
        : ((state.poseOf(camera.id) ?? camera) as CameraPose);
      const frameTime = frame ? frame.time : state.t;
      const blob = await captureDirectorFrame({
        scene,
        cameraId: camera.id,
        pose,
        aspect: camera.aspect,
        time: frameTime,
        visuals: runtimeStageVisuals(state),
        poseOf: poseLookupAt(scene, frameTime, state.pending),
      });
      const after = useDirectorStore.getState();
      if (after.sessionId !== sessionId) return;
      if (!after.scene?.cameras.some((item) => item.id === camera.id)) return;
      if (!blob) {
        toast.error("试拍失败，请重试");
        return;
      }
      const previous = after.tempCapture;
      if (previous) URL.revokeObjectURL(previous.url);
      const url = URL.createObjectURL(blob);
      after.setTempCapture({ url, cameraId: camera.id, time: state.t });
    } catch {
      if (useDirectorStore.getState().sessionId === sessionId) toast.error("试拍失败，请重试");
    } finally {
      if (useDirectorStore.getState().sessionId === sessionId) setCapturing(false);
    }
  };

  const clearCapture = () => {
    const current = useDirectorStore.getState().tempCapture;
    if (current) URL.revokeObjectURL(current.url);
    useDirectorStore.getState().setTempCapture(null);
  };

  const tempCamera = tempCapture
    ? (cameras.find((c) => c.id === tempCapture.cameraId)?.name ?? "机位")
    : "";

  return (
    <div ref={layerRef} data-director-overlay className="pointer-events-none absolute inset-0">
      {collapsed ? (
        <ChromeButton
          ref={toggleRef}
          aria-label="展开机位预览"
          aria-expanded={false}
          title={active ? `展开机位预览 · ${active.name}` : "展开机位预览"}
          className="bg-chrome ring-chrome-border text-foreground pointer-events-auto absolute right-3 bottom-3 h-9 max-w-[min(8rem,38%)] px-3 text-xs font-medium shadow-lg ring-1 backdrop-blur-xl"
          onClick={togglePreview}
        >
          <Video />
          <span className="truncate">机位预览</span>
        </ChromeButton>
      ) : (
        <div
          role="region"
          aria-label="机位预览"
          onKeyDown={(event) => {
            if (split || event.key !== "Escape" || event.target instanceof HTMLSelectElement)
              return;
            event.stopPropagation();
            togglePreview();
          }}
          style={
            split
              ? { width: `${splitShare * 100}%` }
              : { width: floating.panelWidth, bottom: floating.bottom }
          }
          className={cn(
            "pointer-events-auto absolute flex flex-col overflow-hidden",
            split
              ? "bg-card border-border inset-y-0 right-0 border-l"
              : "bg-chrome ring-chrome-border right-3 rounded-2xl shadow-lg ring-1 backdrop-blur-xl",
          )}
        >
          <div className="border-border flex h-10 shrink-0 items-center gap-1 border-b px-1">
            {cameras.length > 1 ? (
              <select
                aria-label="预览机位"
                className="text-foreground bg-chrome-hover focus-visible:ring-ring h-8 min-w-0 flex-1 truncate rounded-lg pl-1 text-xs outline-none focus-visible:ring-2"
                value={activeId}
                onChange={(event) => useDirectorStore.getState().select(event.target.value)}
              >
                {cameras.map((camera) => (
                  <option className="bg-card" key={camera.id} value={camera.id}>
                    {camera.name}
                  </option>
                ))}
              </select>
            ) : (
              <button
                type="button"
                disabled={!active}
                title={active?.name}
                onClick={() => active && useDirectorStore.getState().select(active.id)}
                className="text-foreground hover:bg-chrome-hover focus-visible:ring-ring inline-flex h-8 min-w-0 flex-1 items-center gap-1 rounded-lg px-1.5 text-xs font-medium outline-none focus-visible:ring-2"
              >
                <Video className="size-3.5 shrink-0" />
                <span className="truncate">{active?.name ?? "机位"}</span>
              </button>
            )}
            <ChromeButton
              title={
                readOnly
                  ? "只读模式，不能新建机位"
                  : canAddCamera
                    ? "新建机位"
                    : limitMessage("camera")
              }
              disabled={!canAddCamera}
              onClick={() => useDirectorStore.getState().addObject("camera")}
              aria-label="新建机位"
            >
              <Plus />
            </ChromeButton>
            <ChromeButton
              title={
                readOnly
                  ? "只读模式，不能试拍"
                  : !active
                    ? "先选中一台机位"
                    : "临时试拍：只检查当前取景，仅本次会话有效，不上传、不保存、刷新丢失"
              }
              aria-label="临时试拍"
              disabled={!active || capturing || readOnly}
              onClick={() => void capture()}
            >
              {capturing ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Camera className="size-3.5" />
              )}
            </ChromeButton>
            <ChromeButton
              disabled={splitDisabled}
              title={
                splitDisabled ? "当前空间不足，机位画面保持浮窗" : split ? "收成浮窗" : "左右分栏"
              }
              aria-label={
                splitDisabled ? "当前空间不足，机位画面保持浮窗" : split ? "收成浮窗" : "左右分栏"
              }
              onClick={() => {
                if (split) setPreference({ compact, collapsed: false });
                useDirectorStore.getState().toggleSplit();
              }}
            >
              {split ? <PictureInPicture2 /> : <Columns2 />}
            </ChromeButton>
            {!split && (
              <ChromeButton
                ref={toggleRef}
                title="收起机位预览"
                aria-label="收起机位预览"
                aria-expanded
                onClick={togglePreview}
              >
                <ChevronDown />
              </ChromeButton>
            )}
          </div>
          {active ? (
            <>
              <div className="text-muted-foreground flex h-6 shrink-0 items-center gap-1 overflow-x-auto px-2 text-[11px] whitespace-nowrap tabular-nums">
                <span className="bg-muted rounded px-1.5">FOV {fov}°</span>
                <span className="bg-muted rounded px-1.5">{aspectLabel(active.aspect)}</span>
                <span className="bg-muted rounded px-1.5">{t.toFixed(2)}s</span>
                {moveActive && (
                  <span
                    className="bg-muted text-foreground rounded px-1.5"
                    title="A→B 运镜：画幅取自 A，末帧抵达 B；不改写原关键帧"
                  >
                    A→B
                  </span>
                )}
              </div>
              {tempCapture && (
                <div className="border-border bg-muted/30 flex h-14 shrink-0 items-center gap-2 border-t px-2 text-[11px]">
                  <img
                    src={tempCapture.url}
                    alt="临时试拍画面"
                    className="bg-background h-10 w-auto max-w-12 shrink-0 rounded object-contain"
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-foreground truncate font-medium tabular-nums"
                      title={tempCamera}
                    >
                      临时试拍 · {tempCamera} · {tempCapture.time.toFixed(2)}s
                    </div>
                    <div
                      className="text-muted-foreground truncate"
                      title="仅本次会话，不上传、不保存、刷新即丢"
                    >
                      仅本次会话，刷新即丢
                    </div>
                  </div>
                  <ChromeButton
                    title="清除临时试拍"
                    aria-label="清除临时试拍"
                    onClick={clearCapture}
                  >
                    <X />
                  </ChromeButton>
                </div>
              )}
              <div
                ref={bodyRef}
                className={cn("grid min-h-0 place-items-center", split && "flex-1")}
              >
                <div ref={hostRef} className="bg-background" style={{ width, height }} />
              </div>
            </>
          ) : (
            <div
              className={cn(
                "text-muted-foreground flex flex-col items-center gap-2 py-8 text-xs",
                split && "flex-1 justify-center",
              )}
            >
              还没有机位
              <button
                type="button"
                disabled={!canAddCamera}
                title={readOnly ? "只读模式，不能新建机位" : undefined}
                onClick={() => useDirectorStore.getState().addObject("camera")}
                className="bg-muted text-foreground hover:bg-muted/70 inline-flex h-7 items-center gap-1 rounded-md px-2.5 disabled:opacity-40"
              >
                <Plus className="size-3.5" />
                添加一台机位
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
