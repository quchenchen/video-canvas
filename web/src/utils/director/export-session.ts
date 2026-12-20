// 导出前冻结输入：先等视觉资产地址解析完成，再固定场景、Stage3D、视觉设置与资产地址。
import { useDirectorStore } from "@/store/director";
import type { DirectorScene, Stage3DState } from "@/types";
import type { EditorStageExtras } from "@/utils/stage3d/editor-scene";

import { ensureDirectorVisualAssetUrls } from "./asset-urls";
import type { StageVisuals } from "./stage";
import { stageVisualsFromEditor } from "./stage-visuals";

/** 一次导出开始时冻结的全部场景输入 */
export type PreparedDirectorExport = {
  /** 发起导出时的导演台会话编号 */
  sessionId: number;
  /** 冻结的场景版本 */
  scene: DirectorScene;
  /** 冻结的 Stage3D 状态（供 A→B 运镜取姿态） */
  stage3d: Stage3DState | null;
  /** 冻结的导演台独有字段 */
  extras: EditorStageExtras;
  /** 冻结的渲染视觉设置（含完整资产地址） */
  visuals: StageVisuals;
};

/** 导出准备结果：等待失败/会话切换时阻止导出，避免静默缺背景或 GLB */
export type PrepareDirectorExportResult =
  | {
      /** 输入已冻结，可以开始导出 */
      ok: true;
      /** 冻结后的输入 */
      input: PreparedDirectorExport;
    }
  | {
      /** 未开始导出 */
      ok: false;
      /** stale 表示等待期间已切换导演台；assets 表示视觉资产地址加载失败 */
      reason: "stale" | "assets";
    };

/**
 * 等当前会话所需的视觉资产地址解析完成，再冻结导出输入。
 * 解析过程中切换会话或素材地址失败时返回失败，不开始导出。
 * @returns 冻结后的导出输入或阻止原因
 */
export async function prepareDirectorExport(): Promise<PrepareDirectorExportResult> {
  const initial = useDirectorStore.getState();
  const sessionId = initial.sessionId;
  const ready = await ensureDirectorVisualAssetUrls();
  const state = useDirectorStore.getState();
  if (state.sessionId !== sessionId || !state.scene) return { ok: false, reason: "stale" };
  if (!ready.ok) return { ok: false, reason: "assets" };
  return {
    ok: true,
    input: {
      sessionId,
      scene: state.scene,
      stage3d: state.currentStage3D(),
      extras: state.extras,
      visuals: stageVisualsFromEditor(state.extras, state.assetUrls),
    },
  };
}
