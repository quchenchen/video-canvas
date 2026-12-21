import { cliText } from "../locale.ts";
import { APIError } from "../client.ts";
import type { Canvas, CanvasNodeData, Ctx, Graph, OpsResult } from "../types.ts";
import { canvasPath, collaborationRequest, CollaborationError } from "./collaboration.ts";
import { isWireVersion } from "./collaboration-version.ts";

const maxAssetId = 18_446_744_073_709_551_615n;

export function referenceId(value: unknown): string | undefined {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof id === "string" && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= maxAssetId) return id;
}

export function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 上游节点此刻能带入的图片在备案勾选里对应的 key（与 Web canvasFilingImages 一致）。 */
function upstreamImageKeys(graph: Graph, sourceId: string): string[] {
  const source = graph.nodes?.find((node) => node.id === sourceId);
  const data = source?.data;
  if (!data || source.type === "group" || data.status === "running") return [];
  if (data.kind === "image") {
    const id = referenceId(data.assetId);
    return id ? [`source:${sourceId}`, `asset:${id}`] : [];
  }
  if (data.kind === "character") {
    const avatar = referenceId(data.assetId);
    if (!avatar) return [];
    const keys = [`source:${sourceId}`, `asset:${avatar}`];
    const character = objectRecord(data.character);
    const extras = Array.isArray(character?.extras) ? character.extras : [];
    for (const extra of extras) {
      const id = referenceId(objectRecord(extra)?.assetId);
      if (id) keys.push(`asset:${id}`);
    }
    return keys;
  }
  return [];
}

function validFilingKeys(
  graph: Graph,
  nodeId: string,
  data: CanvasNodeData | undefined,
): Set<string> {
  const keys = new Set<string>();
  const images = objectRecord(data?.params)?.images;
  if (Array.isArray(images)) {
    for (const item of images) {
      const id = referenceId(item);
      if (id) keys.add(`asset:${id}`);
    }
  }
  for (const edge of graph.edges ?? []) {
    if (edge.target !== nodeId) continue;
    for (const key of upstreamImageKeys(graph, edge.source)) keys.add(key);
  }
  return keys;
}

export function filteredFilingRefs(
  graph: Graph,
  nodeId: string,
  data: CanvasNodeData | undefined,
): string[] | undefined {
  if (data?.kind !== "video" || !Array.isArray(data.filedImageRefs)) return undefined;
  const keys = validFilingKeys(graph, nodeId, data);
  return [
    ...new Set(
      data.filedImageRefs.filter((ref): ref is string => typeof ref === "string" && keys.has(ref)),
    ),
  ];
}

/** 显式版本始终走协作计划。个人操作再核对所属画布和版本，防止探测后画布已开启协作。 */
export async function loadPersonalCanvas(ctx: Ctx, code: string): Promise<Canvas> {
  // 旧站点可能忽略 view 参数并在打开短剧详情时同步文稿。缺少快照路由就停止。
  let canvas: Canvas;
  try {
    canvas = await collaborationRequest<Canvas>(ctx, canvasPath(code) + "/snapshot");
  } catch (err) {
    if (err instanceof APIError && err.status === 404) {
      throw new APIError(
        err.code,
        cliText(
          "无法读取画布快照，请检查访问权限或站点版本",
          "Cannot read the canvas snapshot. Check access and server support.",
        ),
        err.status,
      );
    }
    throw err;
  }
  if (canvas.collaboration_active || canvas.collaboration_role)
    throw new CollaborationError(
      30018,
      cliText("请重新读取当前协作会话", "Reload the current collaboration session."),
      409,
      "epoch_expired",
    );
  if (
    (canvas.id !== code && canvas.id !== code.toLowerCase()) ||
    !isWireVersion(canvas.revision) ||
    !canvas.payload_json
  )
    throw new APIError(
      -1,
      cliText("服务端返回了无效的画布快照", "The server returned an invalid canvas snapshot."),
      502,
    );
  return canvas;
}

export function commitPersonalInput(
  ctx: Ctx,
  code: string,
  canvas: Canvas,
  edit: { nodeAppend: unknown } | { dataPatch: unknown },
) {
  return collaborationRequest<OpsResult>(ctx, canvasPath(code) + "/ops", {
    method: "POST",
    body: { revision: canvas.revision, ...edit },
  });
}

export function announcePersonal(ctx: Ctx, canvas: Canvas, code: string, lines: string[]): void {
  ctx.stderr(
    cliText(
      `画布：${canvas.title}（${code}）当前版本 ${canvas.revision}`,
      `Canvas: ${canvas.title} (${code}), revision ${canvas.revision}`,
    ),
  );
  ctx.stderr(cliText("将提交以下改动：", "Review these changes:"));
  for (const line of lines) ctx.stderr(`  ${line}`);
}
