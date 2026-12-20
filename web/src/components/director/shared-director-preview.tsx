import { lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { useDirectorStore } from "@/store/director";
import type { DirectorScene } from "@/types";
import { CanvasIdContext } from "@/utils/canvas/canvas-id";
import { resolveDirectorAssetUrl } from "@/utils/director/asset-urls";
import { loadFigureModels } from "@/utils/director/figure";
import { sceneModels } from "@/utils/director/preload";
import { referencedStageAssetIds } from "@/utils/director/stage-visuals";
import { supportsWebGL2 } from "@/utils/director/webgl";
import { editorContentKey, resolveEditorData } from "@/utils/stage3d/editor-scene";

const DirectorViewport = lazy(() =>
  import("./director-viewport").then((module) => ({ default: module.DirectorViewport })),
);

const PREVIEW_SESSION = "shared-preview";

const EMPTY_ASSET_URLS: Record<string, string> = {};

function LoadingScene() {
  return (
    <p role="status" className="p-4">
      正在加载场景…
    </p>
  );
}

/** 共享只读预览：按节点数据（优先 Stage3D v2，兼容旧 scene）渲染，不提供任何写入/上传入口 */
export default function SharedDirectorPreview({
  scene,
  stage3d,
  assetUrls = EMPTY_ASSET_URLS,
}: {
  scene?: DirectorScene;
  stage3d?: unknown;
  /** 共享/协作投影附带的画布作用域 Stage3D 素材地址表 */
  assetUrls?: Record<string, string>;
}) {
  const resolved = useMemo(
    () => resolveEditorData({ scene, stage3d, readOnly: true }),
    [scene, stage3d],
  );
  const view = resolved.scene;
  const canvasId = useContext(CanvasIdContext);
  const webgl = useMemo(() => supportsWebGL2(), []);
  const [ready, setReady] = useState(false);
  const time = useDirectorStore((state) => state.t);
  const playing = useDirectorStore((state) => state.playing);
  const camera = useDirectorStore((state) =>
    state.viewMode === "camera" ? state.scene?.activeCameraId : "",
  );

  useEffect(() => {
    const director = useDirectorStore.getState();
    if (director.nodeId !== PREVIEW_SESSION) {
      director.open(
        PREVIEW_SESSION,
        { scene, stage3d, readOnly: true },
        { canvasId: canvasId ?? undefined, assetUrls },
      );
      return;
    }
    const cameraId = director.viewMode === "camera" ? director.scene?.activeCameraId : undefined;
    const keepCamera = !!cameraId && view.cameras.some((item) => item.id === cameraId);
    const nextScene = keepCamera ? { ...view, activeCameraId: cameraId } : view;
    useDirectorStore.setState({
      scene: nextScene,
      extras: resolved.extras,
      baseStage3D: resolved.base ?? null,
      storedKind: resolved.kind,
      editRule: resolved.rule,
      readOnlyReason: resolved.readOnlyReason ?? "shared",
      baselineEditorKey: editorContentKey(view, resolved.extras),
      canvasId: canvasId ?? director.canvasId,
      assetUrls: { ...director.assetUrls, ...assetUrls },
      t: Math.min(director.t, view.duration),
      playing: director.playing && director.t < view.duration,
      viewMode: keepCamera ? "camera" : "director",
      selectedId: keepCamera ? cameraId : null,
    });
  }, [resolved, scene, stage3d, view, canvasId, assetUrls]);

  useEffect(
    () => () => {
      const director = useDirectorStore.getState();
      if (director.nodeId === PREVIEW_SESSION) director.reset();
    },
    [],
  );

  // 只读预览优先用投影附带的画布作用域地址；缺失时也走画布媒体下载，不访问所有者素材接口
  useEffect(() => {
    const store = useDirectorStore.getState();
    if (store.nodeId !== PREVIEW_SESSION) return;
    const sessionId = store.sessionId;
    const ids = referencedStageAssetIds({
      extras: resolved.extras,
      scene: view,
      base: resolved.base,
    });
    for (const id of ids) {
      if (store.assetUrls[id]) continue;
      void resolveDirectorAssetUrl(id, {
        sessionId,
        canvasId: store.canvasId,
        preferScoped: true,
      });
    }
  }, [resolved.base, resolved.extras, view, canvasId, assetUrls]);

  useEffect(() => {
    if (!webgl) return;
    let active = true;
    const showScene = () => {
      if (active) setReady(true);
    };
    void loadFigureModels(sceneModels(view)).then(showScene, showScene);
    return () => {
      active = false;
    };
  }, [view, webgl]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const advance = (now: number) => {
      const state = useDirectorStore.getState();
      const next = state.t + (now - last) / 1000;
      last = now;
      state.setTime(next);
      if (next >= view.duration) state.setPlaying(false);
      else frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, view.duration]);

  const toggle = () => {
    const state = useDirectorStore.getState();
    if (state.t >= view.duration) state.setTime(0);
    state.setPlaying(!state.playing);
  };

  return (
    <div className="space-y-3">
      <div className="bg-muted relative h-[min(56dvh,36rem)] overflow-hidden rounded-lg">
        {!webgl ? (
          <p
            role="status"
            className="text-muted-foreground grid h-full place-items-center p-4 text-center text-xs leading-relaxed"
          >
            当前浏览器不支持 3D（WebGL2），无法预览该导演台场景；请用新版 Chrome / Edge 打开。
          </p>
        ) : ready ? (
          <Suspense fallback={<LoadingScene />}>
            <DirectorViewport readOnly />
          </Suspense>
        ) : (
          <LoadingScene />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" disabled={!ready || !webgl} onClick={toggle}>
          {playing ? "暂停" : "播放"}
        </Button>
        <input
          type="range"
          aria-label="播放进度"
          className="min-w-32 flex-1"
          min={0}
          max={view.duration}
          step={0.01}
          value={time}
          disabled={!ready || !webgl}
          onChange={(event) => useDirectorStore.getState().setTime(Number(event.target.value))}
        />
        <span className="text-muted-foreground text-xs tabular-nums">
          {time.toFixed(1)} / {view.duration.toFixed(1)} 秒
        </span>
        <select
          aria-label="查看机位"
          value={camera}
          className="bg-muted max-w-40 rounded-md p-1"
          onChange={(event) => {
            const director = useDirectorStore.getState();
            if (event.target.value) director.enterCameraView(event.target.value);
            else director.setViewMode("director");
          }}
        >
          <option value="">导演视角</option>
          {view.cameras.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
