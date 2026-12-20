// 编辑器与共享预览共用的渲染视觉参数：带上资产失败/成功回执，供面板分区显示错误与重试。
import { useDirectorStore } from "@/store/director";

import { resolveDirectorAssetUrl } from "./asset-urls";
import type { StageVisuals } from "./stage";
import { stageVisualsFromEditor } from "./stage-visuals";

/** 当前编辑器状态的视觉参数；背景/GLB 失败写回 assetErrors，成功时清除 */
export function runtimeStageVisuals(state = useDirectorStore.getState()): StageVisuals {
  return {
    ...stageVisualsFromEditor(state.extras, state.assetUrls, state.assetRetry),
    onAssetError: (assetId, kind) =>
      useDirectorStore
        .getState()
        .setAssetError(assetId, kind === "glb" ? "GLB 加载失败，已用占位体" : "背景图加载失败"),
    onAssetReady: (assetId) => useDirectorStore.getState().clearAssetError(assetId),
  };
}

/** 资产重试：地址还没拿到时先重新取地址，已拿到时递增重试计数让渲染层重新加载 */
export function retryDirectorAsset(assetId: string) {
  const state = useDirectorStore.getState();
  if (!state.assetUrls[assetId]) {
    state.clearAssetError(assetId);
    void resolveDirectorAssetUrl(assetId, {
      sessionId: state.sessionId,
      canvasId: state.canvasId,
    });
    return;
  }
  state.retryAsset(assetId);
}
