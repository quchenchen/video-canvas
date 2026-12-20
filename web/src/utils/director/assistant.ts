import type { useDirectorStore } from "@/store/director";
import { editorContentKey } from "@/utils/stage3d/editor-scene";
import { STAGE3D_SAVE_LABELS, type Stage3DSaveStatus } from "@/utils/stage3d/session";
import {
  COLLAPSED_TIMELINE_HEIGHT,
  HEADER_HEIGHT,
  MIN_VIEWPORT,
  NAV_WIDTH,
  type Frame,
} from "./layout";

export { directorMessage, readDirectorMessage } from "@/utils/agent/director-message";

export function assistantUnavailable(enabled: boolean, modelCount: number | null) {
  if (!enabled) return "当前画布没有使用小镜的权限";
  if (modelCount === null) return "正在加载小镜模型…";
  if (!modelCount) return "暂无可用模型，请联系管理员检查小镜配置";
  return null;
}

/** 只有已经写回节点的场景才可以交给服务端读取，防抖窗口内再比较一次当前实际内容。 */
export function stageSendBlock(
  state: ReturnType<typeof useDirectorStore.getState>,
  status: Stage3DSaveStatus,
) {
  if (!state.scene || !state.nodeId || state.readOnlyReason)
    return "当前导演台只读，无法交给小镜修改";
  if (state.exporting) return "正在导出，请完成后再发送";
  if (Object.keys(state.pending).length) return "请先记录关键帧或取消临时姿态";
  if (status === "failed" || status === "conflict" || status === "too-large")
    return STAGE3D_SAVE_LABELS[status] + "，请处理后再发送";
  if (
    state.gestureBase ||
    status !== "confirmed" ||
    editorContentKey(state.scene, state.extras) !== state.baselineEditorKey
  )
    return "舞台正在同步，请稍后发送";
  if (state.storedKind === "v1") return "请先在导演台编辑并保存一次，升级旧版场景后再发送";
  return null;
}

const BAR_HEIGHT = 56;
const DOCK_WIDTH = 380;

/** 高度不足时保留顶栏入口，聊天区在宽屏占用独立的右栏，窄屏使用抽屉。 */
export function assistantLayout(area: Frame, visible: boolean, open: boolean) {
  const drawer = area.width < NAV_WIDTH + MIN_VIEWPORT.width + DOCK_WIDTH || area.height < 460;
  const room =
    area.height >= HEADER_HEIGHT + MIN_VIEWPORT.height + COLLAPSED_TIMELINE_HEIGHT + BAR_HEIGHT;
  return {
    drawer,
    width: visible && open && !drawer ? DOCK_WIDTH : 0,
    barHeight: visible && !open && room ? BAR_HEIGHT : 0,
  };
}
