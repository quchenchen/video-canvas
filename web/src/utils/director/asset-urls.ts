// 导演台 Stage3D 资产地址解析：所有者和协作者都能用同一套会话绑定方式取回背景/GLB/快照地址。
import { getAsset } from "@/api/asset";
import { useDirectorStore } from "@/store/director";
import service from "@/utils/requests/service";

import { visualStageAssetIds } from "./stage-visuals";

/** 等待视觉资产地址后的结果：成功带回完整地址表，失败列出缺失素材（或说明会话已切换） */
export type EnsureVisualAssetsResult =
  | {
      /** 全部视觉素材地址已可用 */
      ok: true;
      /** 当前会话完整的素材地址表 */
      assetUrls: Record<string, string>;
    }
  | {
      /** 仍有素材地址缺失或会话已切换 */
      ok: false;
      /** 缺失地址的素材 ID */
      missing: string[];
      /** 等待期间导演台会话已切换，结果已丢弃 */
      stale?: boolean;
    };

/** 当前会话里正在解析的素材地址请求，按会话与素材去重 */
const inflight = new Map<string, Promise<string | null>>();

/**
 * 画布作用域媒体路径：走登录态请求边看边鉴权，所有者、协作编辑者和共享查看者都能读取。
 * @param canvasId 画布 ID（前端拿到的路由/模型 ID）
 * @param assetId 素材 ID
 * @returns 不带站点前缀的 API 路径
 */
export function canvasScopedMediaPath(canvasId: string, assetId: string): string {
  return `/canvas/${encodeURIComponent(canvasId)}/media/${encodeURIComponent(assetId)}`;
}

async function fetchScopedBlobUrl(canvasId: string, assetId: string): Promise<string | null> {
  const blob = await service.request<Blob>({
    url: canvasScopedMediaPath(canvasId, assetId),
    method: "get",
    responseType: "blob",
    silent: true,
  });
  return URL.createObjectURL(blob);
}

type ResolvedAsset = {
  url: string;
  width?: number | null;
  height?: number | null;
};

async function fetchDirectorAssetUrl(options: {
  assetId: string;
  canvasId: string | null;
  preferScoped: boolean;
}): Promise<ResolvedAsset | null> {
  let resolved: ResolvedAsset | null = null;
  try {
    if (!options.preferScoped) {
      try {
        const asset = await getAsset(options.assetId);
        if (asset.url) {
          resolved = {
            url: asset.url,
            width: asset.width,
            height: asset.height,
          };
        }
      } catch {
        resolved = null;
      }
    }
    if (!resolved?.url && options.canvasId) {
      const url = await fetchScopedBlobUrl(options.canvasId, options.assetId);
      if (url) resolved = { url };
    }
  } catch {
    resolved = null;
  }
  return resolved;
}

/**
 * 解析一个导演台素材地址并写回当前会话；失败写入 assetErrors，会话切换后丢弃结果。
 * 非共享预览先试 `/assets/:id`，失败再回退到画布作用域媒体下载，兼容协作者。
 * @param assetId 素材 ID
 * @param options 发起解析时的会话与画布上下文
 * @returns 解析到的地址；失败或会话已切换时返回 null
 */
export function resolveDirectorAssetUrl(
  assetId: string,
  options: {
    /** 发起解析时的会话编号 */
    sessionId: number;
    /** 当前画布 ID，空时只能走所有者素材接口 */
    canvasId: string | null;
    /** 共享查看者直接走画布作用域解析，不访问所有者专属接口 */
    preferScoped?: boolean;
  },
): Promise<string | null> {
  const current = useDirectorStore.getState();
  if (current.sessionId !== options.sessionId || !current.nodeId) return Promise.resolve(null);
  if (current.assetUrls[assetId]) return Promise.resolve(current.assetUrls[assetId]);
  const preferScoped = !!options.preferScoped;
  const key = `${options.sessionId}|${options.canvasId ?? ""}|${preferScoped ? "scoped" : "auto"}|${assetId}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const promise = fetchDirectorAssetUrl({ assetId, canvasId: options.canvasId, preferScoped })
    .then((resolved) => {
      const store = useDirectorStore.getState();
      if (store.sessionId !== options.sessionId || !store.nodeId) {
        if (resolved?.url.startsWith("blob:")) URL.revokeObjectURL(resolved.url);
        return null;
      }
      if (resolved?.url) {
        store.setAssetUrl(assetId, resolved.url);
        if (resolved.width && resolved.height) {
          store.setAssetDimensions(assetId, { width: resolved.width, height: resolved.height });
        }
        store.clearAssetError(assetId);
        return resolved.url;
      }
      store.setAssetError(assetId, "素材地址加载失败");
      return null;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

/**
 * 在导出/试拍/快照冻结输入前等所有视觉资产（背景、场景/道具 GLB）地址就绪。
 * 地址失败时不静默继续，返回缺失列表让调用方提示并中止。
 * @returns 成功时的完整地址表，或缺失/会话切换结果
 */
export async function ensureDirectorVisualAssetUrls(): Promise<EnsureVisualAssetsResult> {
  const initial = useDirectorStore.getState();
  const sessionId = initial.sessionId;
  const ids = initial.scene
    ? visualStageAssetIds({
        extras: initial.extras,
        scene: initial.scene,
        base: initial.baseStage3D,
      })
    : [];
  if (ids.length === 0) return { ok: true, assetUrls: initial.assetUrls };
  await Promise.all(
    ids.map((id) =>
      initial.assetUrls[id]
        ? Promise.resolve(initial.assetUrls[id])
        : resolveDirectorAssetUrl(id, {
            sessionId,
            canvasId: initial.canvasId,
          }),
    ),
  );
  const after = useDirectorStore.getState();
  if (after.sessionId !== sessionId || !after.scene) {
    return { ok: false, missing: ids, stale: true };
  }
  const missing = ids.filter((id) => !after.assetUrls[id]);
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, assetUrls: after.assetUrls };
}
