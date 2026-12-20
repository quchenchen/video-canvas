import type { DirectorScene, Stage3DState } from "@/types";
import type { EditorStageExtras } from "@/utils/stage3d/editor-scene";

import type { StageVisuals } from "./stage";

/** 从工作台独有字段与资产地址表生成渲染层视觉参数 */
export function stageVisualsFromEditor(
  extras: EditorStageExtras | undefined,
  assetUrls: Record<string, string>,
  retryNonce?: Record<string, number>,
): StageVisuals {
  return {
    lightingPreset: extras?.lightingPreset,
    keyLightAngle: extras?.keyLightAngle,
    ambientIntensity: extras?.ambientIntensity,
    showGrid: extras?.showGrid,
    backdropUrl: extras?.backdropAssetId ? assetUrls[extras.backdropAssetId] : undefined,
    ...(extras?.backdropAssetId ? { backdropAssetId: extras.backdropAssetId } : {}),
    ...(extras?.actorJoints ? { actorJoints: extras.actorJoints } : {}),
    assetUrls,
    ...(retryNonce ? { retryNonce } : {}),
  };
}

/** 舞台里引用的全部资产 ID（背景、场景/道具 GLB、快照、最近抓取图），去重后排序 */
export function referencedStageAssetIds(input: {
  extras?: EditorStageExtras | null;
  scene?: Pick<DirectorScene, "props"> | null;
  base?: Stage3DState | null;
}): string[] {
  const ids = new Set<string>();
  const add = (id?: string) => {
    if (id) ids.add(id);
  };
  add(input.extras?.backdropAssetId);
  add(input.extras?.glbAssetId);
  for (const snapshot of input.extras?.snapshots ?? []) add(snapshot.assetId);
  for (const prop of input.scene?.props ?? []) add(prop.glbAssetId);
  for (const prop of input.base?.props ?? []) add(prop.glbAssetId);
  for (const camera of input.base?.cameras ?? []) add(camera.lastCaptureAssetId);
  return [...ids].sort();
}

/** 共享/协作投影附带的节点级 Stage3D 素材地址表；只接受画布媒体地址，忽略其它来源 */
export function projectedStageAssetUrls(
  input: { stage3dAssetUrls?: unknown } | null | undefined,
): Record<string, string> {
  const raw = input?.stage3dAssetUrls;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const urls: Record<string, string> = {};
  for (const [id, url] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof url === "string" && url.startsWith("/api/v1/canvas-media/")) urls[id] = url;
  }
  return urls;
}

/** 渲染画面真正用到的视觉资产（背景、场景/道具 GLB），不含快照与末次抓取图 */
export function visualStageAssetIds(input: {
  extras?: EditorStageExtras | null;
  scene?: Pick<DirectorScene, "props"> | null;
  base?: Pick<Stage3DState, "props"> | null;
}): string[] {
  const ids = new Set<string>();
  const add = (id?: string) => {
    if (id) ids.add(id);
  };
  add(input.extras?.backdropAssetId);
  add(input.extras?.glbAssetId);
  for (const prop of input.scene?.props ?? []) add(prop.glbAssetId);
  for (const prop of input.base?.props ?? []) add(prop.glbAssetId);
  return [...ids].sort();
}
