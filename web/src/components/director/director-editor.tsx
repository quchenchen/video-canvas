import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { useStore } from "@xyflow/react";
import {
  Bone,
  Check,
  Clock,
  CloudCheck,
  Download,
  Ellipsis,
  Grid2x2,
  LoaderCircle,
  Move,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  RotateCw,
  Scan,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { confirm } from "@/components/admin-ui/confirm-dialog";
import { assistantLayout } from "@/utils/director/assistant";
import { DirectorAgentButton, DirectorPromptBar, DirectorConversation } from "./director-assistant";
import { useDirectorAgent } from "./use-director-agent";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { DURATION, EASE_OUT, TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { CanvasNodeData, FigureModel } from "@/types";
import { resolveDirectorAssetUrl } from "@/utils/director/asset-urls";
import { activeCameraOf } from "@/utils/director/camera-view";
import { referencedStageAssetIds } from "@/utils/director/stage-visuals";
import { blockOnPendingPose } from "@/utils/director/pending-guard";
import { STAGE3D_SAVE_LABELS, type Stage3DSaveStatus } from "@/utils/stage3d/session";
import {
  COLLAPSED_TIMELINE_HEIGHT,
  COMPACT_LAYOUT_WIDTH,
  HEADER_HEIGHT,
  MIN_VIEWPORT,
  NAV_WIDTH,
  type PanelKind,
  panelMax,
  resolveWorkbenchLayout,
} from "@/utils/director/layout";
import { unsupportedExportMessage, canExportVideo } from "@/utils/director/export-engine";
import { disposeThumbRenderer } from "@/utils/director/asset-thumbs";
import { figureModelStatus, loadFigureModels } from "@/utils/director/figure";

import { DirectorAssets } from "./director-assets";
import { isDirectorTypingTarget } from "./keyboard-targets";
import { DirectorExportDialog } from "./director-export-dialog";
import { DirectorPreview } from "./director-preview";
import { DirectorSidebar } from "./director-sidebar";
import { DirectorTimeline } from "./director-timeline";
import { TimelineOverlay } from "./timeline-overlay";
import { DirectorViewport, type DirectorViewportApi } from "./director-viewport";
import { removeDirectorObject } from "./remove-object";
import { NUDGE_STEP, ResizeHandle } from "./resize-handle";
import { ViewportHelp } from "./viewport-help";
import { ViewModeSwitch } from "./view-mode-switch";
import { useDirectorSync } from "./use-director-sync";

/** 分界线的可点击宽度（像素），压在两个面板的交界上 */
const HANDLE_SIZE = 8;
const HANDLE = { width: HANDLE_SIZE, marginLeft: -HANDLE_SIZE / 2 } as const;

/**
 * 导演台全屏编辑器（设计稿 docs/design/3D导演台 §6.3）：懒加载，带着 three.js。
 * 始终是深色（根节点加 dark 类，里面的 token 都取深色那套）。
 * 场景改动自动写回节点；只有导出会在画布上建新节点。
 */
export default function DirectorEditor() {
  const nodeId = useDirectorStore((state) => state.nodeId)!;
  const label = useStore(
    (state) =>
      (state.nodeLookup.get(nodeId)?.data as CanvasNodeData | undefined)?.label ?? "导演台",
  );
  const { status, finish, restoreRemote } = useDirectorSync(nodeId);
  const agent = useDirectorAgent(nodeId, status);
  const { toggle: toggleAgent, open: agentOpen, close: closeAgent, visible: agentVisible } = agent;
  const viewport = useRef<DirectorViewportApi>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(() =>
    useDirectorStore.getState().takeExportOnOpen(),
  );
  const [exportSupported, setExportSupported] = useState<boolean | null>(null);
  /** 场景里用到的人物模型（男、女），形如 "female,male"；变化时才去加载新出现的那个 */
  const modelsKey = useDirectorStore((state) =>
    [...new Set((state.scene?.characters ?? []).map((c) => c.model ?? "male"))].sort().join(","),
  );
  /** 人台模型有没有加载失败：失败时人物是简化形体，给个提示条和重试 */
  const [modelFailed, setModelFailed] = useState(false);
  const retryModel = useCallback(() => {
    setModelFailed(false);
    void loadFigureModels(modelsKey.split(",").filter(Boolean) as FigureModel[]).then((ok) =>
      setModelFailed(!ok),
    );
  }, [modelsKey]);
  const scene = useDirectorStore((state) => state.scene);
  const t = useDirectorStore((state) => state.t);
  const playing = useDirectorStore((state) => state.playing);
  const selectedId = useDirectorStore((state) => state.selectedId);
  const tool = useDirectorStore((state) => state.tool);
  const snap = useDirectorStore((state) => state.snap);
  const labels = useDirectorStore((state) => state.labels);
  const split = useDirectorStore((state) => state.previewSplit);
  const camView = useDirectorStore((state) => activeCameraOf(state.scene, state.viewMode) !== null);
  const assetsOpen = useDirectorStore((state) => state.assetsOpen);
  const panels = useDirectorStore((state) => state.panels);
  const readOnlyReason = useDirectorStore((state) => state.readOnlyReason);
  const jointEditId = useDirectorStore((state) => state.jointEditId);
  const extrasAssetKey = useDirectorStore((state) =>
    referencedStageAssetIds({
      extras: state.extras,
      scene: state.scene,
      base: state.baseStage3D,
    }).join(","),
  );
  const [drawer, setDrawer] = useState<"assets" | "sidebar" | null>(null);
  const [timelineOverlayOpen, setTimelineOverlayOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  /** 窗口大小：编辑器是全屏的，面板尺寸要按它收一收，保证 3D 视口区留够 */
  const [area, setArea] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const onResize = () => setArea({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const assistant = assistantLayout(area, agentVisible, agentOpen);
  // 小镜收起后仍没有空间显示快捷输入时，资产面板只提供复制。
  const fillPrompt = assistantLayout(area, agentVisible, false).barHeight
    ? agent.fillPrompt
    : undefined;
  const available = {
    width: area.width - assistant.width,
    height: area.height - assistant.barHeight,
  };
  const layout = resolveWorkbenchLayout({
    area: available,
    sizes: panels,
    assetsOpen,
    sidebarOpen: !assistant.width,
    timelineOpen: true,
  });
  const sizes = layout.sizes;
  const compact = area.width < COMPACT_LAYOUT_WIDTH;
  const dockedAssets = layout.assetsOpen;
  const dockedSidebar = layout.sidebarOpen;
  const timelineMode = layout.timelineMode;
  const timelineRow =
    timelineMode === "expanded"
      ? layout.timelineHeight
      : timelineMode === "compact"
        ? COLLAPSED_TIMELINE_HEIGHT
        : 0;
  const timelineOverlay = timelineMode !== "expanded";
  const splitDisabled =
    compact ||
    layout.viewport.width * (1 - sizes.split) < MIN_VIEWPORT.width ||
    layout.viewport.width * sizes.split < 240 ||
    layout.viewport.height < MIN_VIEWPORT.height;
  const effectiveSplit = split && !splitDisabled;
  /** 改面板尺寸：夹在它自己的范围里，也不挤掉 3D 视口区的最小尺寸 */
  const setPanel = (kind: PanelKind, value: number) =>
    useDirectorStore
      .getState()
      .setPanel(
        kind,
        Math.min(
          value,
          panelMax(
            kind,
            { ...sizes, sidebar: dockedSidebar ? sizes.sidebar : 0 },
            available,
            dockedAssets,
          ),
        ),
      );
  const savePanels = () => useDirectorStore.getState().savePanels();
  const resetPanel = (kind: PanelKind) => useDirectorStore.getState().resetPanel(kind);

  // 投影已带的地址直接使用；缺的按会话解析（所有者查素材、协作者回退画布作用域媒体下载）
  useEffect(() => {
    if (!extrasAssetKey) return;
    const store = useDirectorStore.getState();
    if (!store.nodeId) return;
    const sessionId = store.sessionId;
    for (const id of extrasAssetKey.split(",").filter(Boolean)) {
      if (store.assetUrls[id]) continue;
      void resolveDirectorAssetUrl(id, { sessionId, canvasId: store.canvasId });
    }
  }, [extrasAssetKey]);
  const canUndo = useDirectorStore((state) => state.past.length > 0);
  const canRedo = useDirectorStore((state) => state.future.length > 0);

  useEffect(() => {
    let alive = true;
    void canExportVideo().then((ok) => alive && setExportSupported(ok));
    rootRef.current?.focus({ preventScroll: true });
    return () => {
      alive = false;
      // 编辑器关了，拍资产缩略图用的渲染器一并释放；拍好的图留在缓存里
      disposeThumbRenderer();
    };
  }, []);

  // 场景里用到哪些人物模型就加载哪些：加载好之前先用简化形体，加载好舞台自己换成人台；
  // 新加一个女性人物时这里会去读女性模型
  useEffect(() => {
    let alive = true;
    const models = modelsKey.split(",").filter(Boolean) as FigureModel[];
    if (models.every((model) => figureModelStatus(model) === "ready")) return;
    void loadFigureModels(models).then((ok) => alive && setModelFailed(!ok));
    return () => {
      alive = false;
    };
  }, [modelsKey]);

  const resolveConflict = useCallback(
    () =>
      void confirm({
        title: "载入最新场景？",
        description:
          "当前舞台有其他修改。载入后会放弃这次尚未同步的本地编辑。取消可留在导演台继续查看。",
        confirmLabel: "放弃本地修改并载入",
        destructive: true,
        onConfirm: () => {
          if (!restoreRemote()) toast("请先结束拖动、处理未记录的姿态，等同步完成后再试");
        },
      }),
    [restoreRemote],
  );
  const close = useCallback(() => {
    const state = useDirectorStore.getState();
    if (state.exporting) {
      toast("导出中，先取消导出再关闭");
      return;
    }
    if (status === "conflict") {
      resolveConflict();
      return;
    }
    if (status === "too-large" || status === "failed") {
      const sessionId = state.sessionId;
      void confirm({
        title: "放弃未保存的编辑？",
        description: "场景还没有保存。关闭导演台会丢失本次未保存的改动。",
        confirmLabel: "放弃并关闭",
        destructive: true,
        onConfirm: () => {
          if (useDirectorStore.getState().sessionId === sessionId) state.close();
        },
      });
      return;
    }
    if (state.scene && !finish(state.scene)) return;
    state.close();
  }, [finish, status, resolveConflict]);

  // 播放：按真实时间推进播放头，到末尾停下
  useEffect(() => {
    if (!playing) return;
    const store = useDirectorStore.getState();
    if (store.scene && store.t >= store.scene.duration) store.setTime(0);
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const state = useDirectorStore.getState();
      if (!state.scene || !state.playing) return;
      const next = state.t + (now - last) / 1000;
      last = now;
      state.setTime(next);
      if (next >= state.scene.duration) state.setPlaying(false);
      else frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const cameraFromView = useCallback(() => {
    const pose = viewport.current?.viewPose();
    if (!pose) return;
    const message = useDirectorStore.getState().addObject("camera", { cameraPose: pose });
    if (message) toast(message);
    else toast.success("已从当前视角新建机位");
  }, []);

  // 快捷键：在捕获阶段处理并拦住，画布自己的快捷键（删节点、复制粘贴）在编辑器打开时不生效
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === "/" &&
        agentVisible &&
        !exportOpen &&
        !drawer &&
        !timelineOverlayOpen &&
        !useDirectorStore.getState().exporting
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleAgent();
        return;
      }
      if (isDirectorTypingTarget(event.target)) return;
      const store = useDirectorStore.getState();
      if (store.exporting) return;
      event.stopPropagation();
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === "y") {
        event.preventDefault();
        store.redo();
      } else if (mod) {
        return;
      } else if (key === "k") {
        if (store.selectedId) store.recordKey(store.selectedId);
      } else if (key === " ") {
        event.preventDefault();
        if (!store.playing && blockOnPendingPose()) return;
        store.setPlaying(!store.playing);
      } else if (key === "1") store.setTool("move");
      else if (key === "2") store.setTool("rotate");
      else if (key === "f") viewport.current?.focusSelected();
      else if (key === "delete" || key === "backspace") {
        if (store.selectedKey) store.deleteSelectedKey();
        else if (store.selectedId) removeDirectorObject(store.selectedId);
      } else if (key === "escape") {
        if (exportOpen) {
          if (!store.exporting) setExportOpen(false);
        } else if (moreOpen) setMoreOpen(false);
        else if (timelineOverlayOpen) setTimelineOverlayOpen(false);
        else if (agentOpen) closeAgent();
        else if (store.selectedId) store.select(null);
        else close();
      }
    };
    // 粘贴也拦住：编辑器打开时不往画布上贴节点
    const onPaste = (event: ClipboardEvent) => {
      if (!isDirectorTypingTarget(event.target)) event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("paste", onPaste, true);
    };
  }, [
    close,
    exportOpen,
    agentOpen,
    closeAgent,
    agentVisible,
    toggleAgent,
    drawer,
    moreOpen,
    timelineOverlayOpen,
  ]);

  useEffect(() => {
    if (drawer === "assets" && dockedAssets) setDrawer(null);
    if (drawer === "sidebar" && dockedSidebar) setDrawer(null);
  }, [drawer, dockedAssets, dockedSidebar]);

  if (!scene) return null;
  const empty = !scene.characters.length && !scene.props.length && !scene.cameras.length;
  const jointActor = jointEditId
    ? scene.characters.find((character) => character.id === jointEditId)
    : undefined;
  const exportBlocked =
    readOnlyReason === "unsupported"
      ? "该导演台数据版本不受支持或已损坏，无法导出"
      : !scene.cameras.length
        ? "没有机位，先添加一台机位"
        : exportSupported === false
          ? unsupportedExportMessage()
          : null;

  const assetsVisible = dockedAssets || drawer === "assets";
  const toggleAssetsPanel = () => {
    if (!layout.canDockAssets) {
      setDrawer((current) => (current === "assets" ? null : "assets"));
      return;
    }
    useDirectorStore.getState().toggleAssets();
  };
  /** 场景页使用同一个资产浏览器。窄屏直接切换抽屉，不叠加两套建模控件。 */
  const revealAssets = () => {
    if (!layout.canDockAssets) {
      setDrawer("assets");
      return;
    }
    if (!dockedAssets) useDirectorStore.getState().toggleAssets();
    setDrawer(null);
  };
  const openSidebarPanel = () => {
    if (assistant.width) {
      closeAgent();
      if (resolveWorkbenchLayout({ area, sizes: panels, assetsOpen }).sidebarOpen) return;
    }
    setDrawer((current) => (current === "sidebar" ? null : "sidebar"));
  };

  return (
    <motion.div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal
      aria-label={`导演台：${label}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: DURATION.slow, ease: EASE_OUT }}
      style={{
        paddingRight: assistant.width,
        gridTemplateColumns: "minmax(0,1fr)",
        gridTemplateRows: `${HEADER_HEIGHT}px minmax(0,1fr) ${timelineRow}px`,
      }}
      className="dark bg-background text-foreground fixed inset-0 z-50 grid outline-none"
    >
      <header
        style={{ marginRight: -assistant.width }}
        className="border-border relative flex min-w-0 items-center gap-1 border-b px-3 max-[520px]:px-1"
      >
        <span
          title={label}
          className="mr-1 min-w-0 max-w-60 truncate text-sm font-semibold max-[520px]:max-w-32 max-[420px]:max-w-14"
        >
          {label}
        </span>
        {!compact && (
          <>
            <ToolButton
              title="撤销（Ctrl+Z）"
              disabled={!canUndo}
              onClick={() => useDirectorStore.getState().undo()}
            >
              <Undo2 />
            </ToolButton>
            <ToolButton
              title="重做（Ctrl+Shift+Z）"
              disabled={!canRedo}
              onClick={() => useDirectorStore.getState().redo()}
            >
              <Redo2 />
            </ToolButton>
            <Divider />
            <ToolButton
              title="吸附：移动 0.25 米、旋转 15° 一档"
              active={snap}
              wide
              onClick={() => useDirectorStore.getState().toggleSnap()}
            >
              <Grid2x2 />
              吸附
            </ToolButton>
            <ToolButton
              title="显示人物和机位名称"
              active={labels}
              wide
              onClick={() => useDirectorStore.getState().toggleLabels()}
            >
              <Type />
              标签
            </ToolButton>
          </>
        )}
        <span className="ml-auto" />
        <SaveStatus status={status} />
        <DirectorAgentButton agent={agent} />
        {!compact && !dockedSidebar && (
          <ToolButton title="打开右侧栏（图层 / 属性 / 场景 / 快照）" onClick={openSidebarPanel}>
            <PanelRight />
          </ToolButton>
        )}
        {timelineMode === "overlay" && (
          <ToolButton
            title={timelineOverlayOpen ? "收起时间轴" : "打开时间轴"}
            active={timelineOverlayOpen}
            onClick={() => setTimelineOverlayOpen((open) => !open)}
          >
            <Clock />
          </ToolButton>
        )}
        {compact && (
          <div className="relative">
            <ToolButton title="更多" active={moreOpen} onClick={() => setMoreOpen((open) => !open)}>
              <Ellipsis />
            </ToolButton>
            {moreOpen && (
              <>
                <button
                  type="button"
                  aria-label="关闭更多菜单"
                  onClick={() => setMoreOpen(false)}
                  className="fixed inset-0 z-40 cursor-default"
                />
                <div
                  role="menu"
                  data-director-overlay
                  aria-label="更多操作"
                  className="bg-card border-border absolute top-9 right-0 z-50 w-44 rounded-md border p-1 shadow-lg"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      setMoreOpen(false);
                    }
                  }}
                >
                  <MenuItem
                    disabled={!canUndo}
                    onClick={() => {
                      useDirectorStore.getState().undo();
                      setMoreOpen(false);
                    }}
                  >
                    <Undo2 className="size-3.5" />
                    撤销
                  </MenuItem>
                  <MenuItem
                    disabled={!canRedo}
                    onClick={() => {
                      useDirectorStore.getState().redo();
                      setMoreOpen(false);
                    }}
                  >
                    <Redo2 className="size-3.5" />
                    重做
                  </MenuItem>
                  <MenuItem active={snap} onClick={() => useDirectorStore.getState().toggleSnap()}>
                    <Grid2x2 className="size-3.5" />
                    吸附（{snap ? "开" : "关"}）
                  </MenuItem>
                  <MenuItem
                    active={labels}
                    onClick={() => useDirectorStore.getState().toggleLabels()}
                  >
                    <Type className="size-3.5" />
                    标签（{labels ? "开" : "关"}）
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMoreOpen(false);
                      openSidebarPanel();
                    }}
                  >
                    <PanelRight className="size-3.5" />
                    右侧栏
                  </MenuItem>
                </div>
              </>
            )}
          </div>
        )}
        <motion.button
          type="button"
          whileTap={exportBlocked ? undefined : TAP}
          disabled={!!exportBlocked}
          title={exportBlocked ?? "导出运镜预览视频"}
          onClick={() => {
            if (blockOnPendingPose()) return;
            setTimelineOverlayOpen(false);
            setExportOpen(true);
          }}
          className="bg-primary text-primary-foreground hover:bg-primary/85 focus-visible:ring-ring ml-2 inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold outline-none focus-visible:ring-2 disabled:opacity-40"
        >
          <Download className="size-3.5" />
          <span className="max-[480px]:sr-only">导出视频</span>
        </motion.button>
        <ToolButton title="关闭（自动保存）" onClick={close}>
          <X />
        </ToolButton>
      </header>

      <div
        style={{
          gridTemplateColumns: [
            `${NAV_WIDTH}px`,
            ...(dockedAssets ? [`${sizes.assets}px`] : []),
            "minmax(0,1fr)",
            ...(dockedSidebar ? [`${sizes.sidebar}px`] : []),
          ].join(" "),
        }}
        className="relative grid min-h-0"
      >
        <nav
          className="border-border flex flex-col items-center gap-1 border-r py-2"
          aria-label="工具"
        >
          <ToolButton
            title={
              !layout.canDockAssets
                ? assetsVisible
                  ? "关闭资产抽屉"
                  : "打开资产抽屉（添加人物、物体、机位）"
                : assetsVisible
                  ? "折叠资产面板"
                  : "展开资产面板（添加人物、物体、机位）"
            }
            active={assetsVisible}
            onClick={toggleAssetsPanel}
          >
            {assetsVisible ? <PanelLeftClose /> : <PanelLeftOpen />}
          </ToolButton>
          <span className="bg-border my-1 h-px w-6" />
          <ToolButton
            title="移动（1）"
            active={tool === "move"}
            onClick={() => useDirectorStore.getState().setTool("move")}
          >
            <Move />
          </ToolButton>
          <ToolButton
            title="旋转（2）"
            active={tool === "rotate"}
            onClick={() => useDirectorStore.getState().setTool("rotate")}
          >
            <RotateCw />
          </ToolButton>
          <span className="bg-border my-1 h-px w-6" />
          <ToolButton
            title="聚焦选中（F）"
            disabled={!selectedId}
            onClick={() => viewport.current?.focusSelected()}
          >
            <Scan />
          </ToolButton>
          <ToolButton
            title={
              readOnlyReason
                ? "只读模式，不能删除对象"
                : selectedId
                  ? "删除选中（Delete）"
                  : "先选中一个对象"
            }
            disabled={!selectedId || !!readOnlyReason}
            onClick={() => selectedId && removeDirectorObject(selectedId)}
          >
            <Trash2 />
          </ToolButton>
        </nav>

        {dockedAssets && (
          <DirectorAssets onCameraFromView={cameraFromView} onFillPrompt={fillPrompt} />
        )}

        <main className="relative min-h-0 min-w-0 overflow-hidden">
          <div
            ref={mainRef}
            className="absolute inset-x-0 top-0"
            style={{ bottom: assistant.barHeight }}
          >
            {/* 导演视角：分栏时收成左边一块（右边是机位画面）；视口自己始终挂着，只是这个容器变窄，WebGL 上下文不重建 */}
            <div
              style={{ right: effectiveSplit ? `${sizes.split * 100}%` : 0 }}
              className="absolute inset-y-0 left-0"
            >
              <DirectorViewport ref={viewport} readOnly={!!readOnlyReason} />
              {!jointActor && <ViewportHelp camera={camView} />}
              {jointActor && (
                <div
                  role="toolbar"
                  aria-label={`关节编辑：${jointActor.name}`}
                  data-director-overlay
                  className="bg-card/95 border-border absolute top-2.5 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-md border px-2 py-1 text-[11px] shadow-md"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      useDirectorStore.getState().setJointEdit(null);
                    }
                  }}
                >
                  <Bone className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="max-w-24 truncate font-medium">{jointActor.name}</span>
                  <span className="text-muted-foreground hidden sm:inline">关节编辑</span>
                  <span className="bg-border mx-0.5 h-4 w-px" />
                  <button
                    type="button"
                    title="完成关节编辑"
                    onClick={() => useDirectorStore.getState().setJointEdit(null)}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-6 items-center gap-1 rounded px-1.5 outline-none focus-visible:ring-2"
                  >
                    <Check className="size-3.5" />
                    完成
                  </button>
                  <button
                    type="button"
                    title="清空当前人物的关节微调"
                    onClick={() => useDirectorStore.getState().updateActorJoints(jointActor.id, {})}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-6 items-center gap-1 rounded px-1.5 outline-none focus-visible:ring-2"
                  >
                    <RotateCcw className="size-3.5" />
                    重置
                  </button>
                  <button
                    type="button"
                    title="退出关节编辑"
                    onClick={() => useDirectorStore.getState().setJointEdit(null)}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-6 items-center rounded px-1.5 outline-none focus-visible:ring-2"
                  >
                    退出
                  </button>
                </div>
              )}
              <div className="pointer-events-none absolute top-11 left-1/2 z-10 flex w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2 flex-col items-center gap-1.5">
                {status === "conflict" && (
                  <button
                    type="button"
                    className="pointer-events-auto bg-card text-foreground border-status-running rounded-md border px-3 py-1.5 text-xs shadow-sm"
                    onClick={resolveConflict}
                  >
                    场景有其他修改 · 查看解决方式
                  </button>
                )}
                {readOnlyReason && (
                  <div
                    role="note"
                    className={cn(
                      "pointer-events-auto flex max-w-full items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs",
                      readOnlyReason === "unsupported"
                        ? "bg-status-running/15 text-foreground border-status-running/40"
                        : "bg-card/95 text-muted-foreground border-border",
                    )}
                  >
                    <TriangleAlert className="text-status-running size-3.5 shrink-0" />
                    {readOnlyReason === "unsupported"
                      ? "该导演台数据版本不受支持或已损坏，仅只读展示并保留原文；无法编辑或导出"
                      : "共享只读预览：仅可查看、播放与切换视角，不能修改、上传或发送"}
                  </div>
                )}
                {modelFailed && (
                  <div className="bg-status-running/15 text-foreground border-status-running/40 pointer-events-auto flex max-w-full items-center gap-2 rounded-md border px-3 py-1.5 text-xs">
                    <TriangleAlert className="text-status-running size-3.5 shrink-0" />
                    人物模型加载失败，已用简化形体代替（导出仍可用）
                    <button
                      type="button"
                      onClick={retryModel}
                      className="hover:bg-muted focus-visible:ring-ring rounded px-1.5 py-0.5 font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2"
                    >
                      重试
                    </button>
                  </div>
                )}
              </div>
              {empty && (
                <p className="text-muted-foreground pointer-events-none absolute inset-0 grid place-items-center text-sm">
                  添加人物或机位开始摆位
                </p>
              )}
              <ViewModeSwitch />
            </div>
            <DirectorPreview splitDisabled={splitDisabled} />
            {effectiveSplit && (
              <ResizeHandle
                orientation="vertical"
                label="机位画面宽度"
                style={{ left: `${(1 - sizes.split) * 100}%`, top: 0, bottom: 0, ...HANDLE }}
                onStart={() => sizes.split * (mainRef.current?.clientWidth ?? 0)}
                onMove={(start, delta) => {
                  const width = mainRef.current?.clientWidth ?? 0;
                  if (width > 0) setPanel("split", (start - delta) / width);
                }}
                onEnd={savePanels}
                onReset={() => resetPanel("split")}
                onNudge={(direction) => {
                  const width = mainRef.current?.clientWidth ?? 0;
                  if (width > 0) setPanel("split", sizes.split - (direction * NUDGE_STEP) / width);
                }}
              />
            )}
          </div>
          <DirectorPromptBar agent={agent} visible={assistant.barHeight > 0} />
        </main>

        {dockedSidebar && <DirectorSidebar onRevealAssets={revealAssets} />}

        {dockedAssets && (
          <ResizeHandle
            orientation="vertical"
            label="资产面板宽度"
            style={{
              left: NAV_WIDTH + sizes.assets - HANDLE_SIZE / 2,
              top: 0,
              bottom: 0,
              width: HANDLE_SIZE,
            }}
            onStart={() => sizes.assets}
            onMove={(start, delta) => setPanel("assets", start + delta)}
            onEnd={savePanels}
            onReset={() => resetPanel("assets")}
            onNudge={(direction) => setPanel("assets", sizes.assets + direction * NUDGE_STEP)}
          />
        )}
        {dockedSidebar && (
          <ResizeHandle
            orientation="vertical"
            label="属性栏宽度"
            style={{
              right: sizes.sidebar - HANDLE_SIZE / 2,
              top: 0,
              bottom: 0,
              width: HANDLE_SIZE,
            }}
            onStart={() => sizes.sidebar}
            onMove={(start, delta) => setPanel("sidebar", start - delta)}
            onEnd={savePanels}
            onReset={() => resetPanel("sidebar")}
            onNudge={(direction) => setPanel("sidebar", sizes.sidebar - direction * NUDGE_STEP)}
          />
        )}
      </div>

      {timelineMode === "expanded" ? (
        <DirectorTimeline />
      ) : timelineMode === "compact" ? (
        <div
          role="region"
          aria-label="时间轴（已折叠）"
          className="border-border bg-card flex h-11 min-w-0 items-center gap-2 border-t px-2"
        >
          <button
            type="button"
            title={playing ? "暂停（空格）" : "播放（空格）"}
            aria-label={playing ? "暂停" : "播放"}
            onClick={() => {
              const store = useDirectorStore.getState();
              if (!store.playing && blockOnPendingPose()) return;
              store.setPlaying(!store.playing);
            }}
            className="text-foreground hover:bg-muted focus-visible:ring-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2"
          >
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          </button>
          <span className="text-xs tabular-nums">
            F{Math.round(t * 24)} · {t.toFixed(2)}s / {scene.duration.toFixed(1)}s
          </span>
          <span className="text-muted-foreground hidden text-[11px] sm:inline">
            时间轴已折叠以保留 3D 视口
          </span>
          <button
            type="button"
            aria-expanded={timelineOverlayOpen}
            onClick={() => setTimelineOverlayOpen((open) => !open)}
            className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-xs outline-none focus-visible:ring-2"
          >
            <Clock className="size-3.5" />
            {timelineOverlayOpen ? "收起时间轴" : "展开时间轴"}
          </button>
        </div>
      ) : null}

      {timelineMode === "expanded" ? (
        <ResizeHandle
          orientation="horizontal"
          label="时间轴高度"
          style={{
            left: 0,
            right: assistant.width,
            bottom: sizes.timeline - HANDLE_SIZE / 2,
            height: HANDLE_SIZE,
          }}
          onStart={() => sizes.timeline}
          onMove={(start, delta) => setPanel("timeline", start - delta)}
          onEnd={savePanels}
          onReset={() => resetPanel("timeline")}
          onNudge={(direction) => setPanel("timeline", sizes.timeline - direction * NUDGE_STEP)}
        />
      ) : null}

      {timelineOverlay && timelineOverlayOpen && (
        <TimelineOverlay onClose={() => setTimelineOverlayOpen(false)} />
      )}

      <Sheet open={drawer === "assets"} onOpenChange={(open) => setDrawer(open ? "assets" : null)}>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="dark bg-card text-foreground border-border motion-reduce:transition-none w-[min(20rem,calc(100vw-3rem))] max-w-none gap-0 border-r p-0"
        >
          <div className="flex min-h-0 flex-1 flex-col [&>aside]:flex-1 [&>aside]:border-r-0">
            <DirectorAssets
              onCameraFromView={cameraFromView}
              onFillPrompt={fillPrompt}
              onClose={() => setDrawer(null)}
            />
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={drawer === "sidebar"}
        onOpenChange={(open) => setDrawer(open ? "sidebar" : null)}
      >
        <SheetContent
          side="right"
          showCloseButton={false}
          className="dark bg-card text-foreground border-border motion-reduce:transition-none w-[min(20rem,calc(100vw-3rem))] max-w-none gap-0 border-l p-0"
        >
          <div className="border-border flex h-11 shrink-0 items-center justify-between border-b px-3">
            <span className="text-sm font-semibold">图层 / 属性 / 场景 / 快照</span>
            <button
              type="button"
              title="关闭侧栏"
              aria-label="关闭侧栏"
              onClick={() => setDrawer(null)}
              className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-2"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col [&>aside]:flex-1 [&>aside]:border-l-0">
            <DirectorSidebar onRevealAssets={revealAssets} />
          </div>
        </SheetContent>
      </Sheet>

      <DirectorConversation
        agent={agent}
        width={assistant.width}
        drawer={assistant.drawer}
        label={label}
      />
      {exportOpen && (
        <DirectorExportDialog
          nodeId={nodeId}
          onClose={() => setExportOpen(false)}
          onBackToCanvas={() => {
            setExportOpen(false);
            close();
          }}
        />
      )}
    </motion.div>
  );
}

function MenuItem({
  active,
  disabled,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "text-foreground hover:bg-muted focus-visible:ring-ring flex h-8 w-full items-center gap-2 rounded px-2 text-left text-xs outline-none focus-visible:ring-2 disabled:opacity-40",
        active && "bg-muted",
      )}
    >
      {children}
    </button>
  );
}

function SaveStatus({ status }: { status: Stage3DSaveStatus }) {
  const pending = status === "pending-sync" || status === "syncing";
  const danger = status === "too-large" || status === "failed" || status === "conflict";
  return (
    <span
      className={cn(
        "text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs",
        danger && "text-destructive",
      )}
      title={STAGE3D_SAVE_LABELS[status]}
      role="status"
      aria-live="polite"
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : danger ? (
        <TriangleAlert className="size-3.5" />
      ) : (
        <CloudCheck className="size-3.5" />
      )}
      <span className="max-[420px]:sr-only">{STAGE3D_SAVE_LABELS[status]}</span>
    </span>
  );
}

function ToolButton({
  title,
  active,
  disabled,
  wide,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  /** 带文字的按钮 */
  wide?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <motion.button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      whileTap={disabled ? undefined : TAP}
      onClick={onClick}
      className={cn(
        "text-foreground hover:bg-muted focus-visible:ring-ring inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md text-xs outline-none focus-visible:ring-2 disabled:opacity-40 [&_svg]:size-4",
        wide ? "px-2.5" : "w-8",
        active && "bg-muted ring-border ring-1",
      )}
    >
      {children}
    </motion.button>
  );
}

function Divider() {
  return <span className="bg-border mx-1 h-5 w-px" />;
}
