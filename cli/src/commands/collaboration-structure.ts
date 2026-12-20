import { personalDuplicatePosition } from "./duplicate-position.ts";
import { randomUUID } from "node:crypto";

import { APIError } from "../client.ts";
import type { Args, CanvasEdge, CanvasNode, CanvasNodeData, Ctx, Graph } from "../types.ts";
import { autoArrange, nodeFrameSize } from "./arrange-auto.ts";
import { intFlag, stringFlag } from "./args.ts";
import { versionFlag } from "./collaboration-version.ts";
import { fetchCanvas } from "./canvas.ts";
import { newCollaborationPlan, requireEditor, runCollaborationPlan } from "./collaboration-plan.ts";
import {
  CollaborationError,
  getCollaboration,
  tryCollaboration,
  type CollaborationChange,
  type CollaborationSnapshot,
} from "./collaboration.ts";
import { commitPersonalStructure, kindName } from "./node.ts";
import { askYes, emit, readJSONFile, requireInteractive } from "./shared.ts";

import {
  announcePersonal,
  commitPersonalInput,
  filteredFilingRefs,
  loadPersonalCanvas,
  objectRecord,
  referenceId,
} from "./personal-node-input.ts";

const referenceTypes = ["images", "videos", "audios"] as const;
function manualReferences(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new APIError(-1, "参考素材输入需要 JSON 对象", 2);
  }
  return Object.fromEntries(
    Object.entries(value).map(([kind, items]) => {
      if (
        !referenceTypes.some((key) => key === kind) ||
        !Array.isArray(items) ||
        items.length > 64
      ) {
        throw new APIError(-1, "参考素材类型须为 images、videos 或 audios，每类最多 64 项", 2);
      }
      return [
        kind,
        items.map((item: unknown) => {
          if (
            !item ||
            typeof item !== "object" ||
            Object.keys(item).length !== 1 ||
            !("assetId" in item)
          ) {
            throw new APIError(-1, "参考素材每项只接受 assetId", 2);
          }
          const assetId = referenceId(item.assetId);
          if (!assetId) throw new APIError(-1, "参考素材 ID 须为正整数，长编号请使用字符串", 2);
          return { assetId };
        }),
      ];
    }),
  );
}

function currentManualReferences(node: CanvasNode) {
  const params = node.data?.params;
  if (!params || typeof params !== "object") return {};
  const fields = params as Record<string, unknown>;
  return Object.fromEntries(
    referenceTypes.flatMap((key) => {
      const items = fields[key];
      if (!Array.isArray(items) || !items.length) return [];
      const references = items.map((item: unknown) => {
        const assetId = referenceId(item);
        if (!assetId) throw new APIError(-1, "画布包含无法精确读取的参考素材 ID", 409);
        return { assetId };
      });
      return [[key, references]];
    }),
  );
}

function namedNode(graph: Graph, id: string): CanvasNode {
  const node = graph.nodes?.find((entry) => entry.id === id);
  if (!node) throw new APIError(-1, `画布上没有节点 ${id}`, 2);
  return node;
}

function position(args: Args) {
  const raw = stringFlag(args.flags, "at", "请用 --at x,y 指定节点坐标");
  const parts = raw.split(",");
  const [x, y] = parts.map(Number);
  if (
    parts.length !== 2 ||
    parts.some((part) => !part.trim()) ||
    x === undefined ||
    y === undefined ||
    ![x, y].every((coordinate) => Number.isFinite(coordinate) && Math.abs(coordinate) <= 1e6)
  ) {
    throw new APIError(-1, "--at 需要两个在 ±1000000 范围内的坐标", 2);
  }
  return { x, y };
}

async function loadEdit(
  ctx: Ctx,
  code: string,
  args: Args,
  existing?: CollaborationSnapshot,
): Promise<CollaborationSnapshot> {
  const epoch = versionFlag(args.flags, "epoch");
  const revision = versionFlag(args.flags, "revision");
  if (epoch === undefined || revision === undefined) {
    throw new APIError(-1, "请先读取当前画布，再指定 --epoch 和 --revision", 2);
  }
  const snapshot = existing ?? (await getCollaboration(ctx, code));
  requireEditor(snapshot);
  if (snapshot.epoch !== epoch)
    throw new CollaborationError(30018, "协作会话已变更", 409, "epoch_expired");
  if (snapshot.canvas.revision !== revision)
    throw new CollaborationError(30002, "画布观察版本已变化", 409, "conflict");
  return snapshot;
}

async function confirmEdit(
  ctx: Ctx,
  snapshot: CollaborationSnapshot,
  change: CollaborationChange,
  destructive = false,
): Promise<void> {
  return commitStructure(ctx, snapshot, [change], destructive);
}

async function commitStructure(
  ctx: Ctx,
  snapshot: CollaborationSnapshot,
  changes: CollaborationChange[],
  requireBaseRevision = false,
): Promise<void> {
  const plan = await newCollaborationPlan(ctx, snapshot, changes, requireBaseRevision);
  const result = await runCollaborationPlan(ctx, plan);
  emit(ctx, result, `已确认操作 ${plan.opId}，版本 ${result.revision}`);
}

export async function canvasNodeRead(ctx: Ctx, args: Args, action: "list" | "get"): Promise<void> {
  const [code, id] = args.positional;
  if (!code || (action === "get" && !id))
    throw new APIError(-1, "用法：canvas node list|get <画布> [节点]", 2);
  const canvas = await fetchCanvas(ctx, code);
  const graph = canvas.payload_json ?? {};
  const version = {
    revision: String(canvas.revision),
    epoch: canvas.collaboration_epoch?.toString(),
  };
  if (action === "get" && id) {
    const node = namedNode(graph, id);
    return emit(ctx, { ...version, node }, JSON.stringify(node, null, 2));
  }
  const kind =
    args.flags.kind === undefined ? undefined : stringFlag(args.flags, "kind", "--kind <节点类型>");
  const group =
    args.flags.group === undefined
      ? undefined
      : stringFlag(args.flags, "group", "--group <组编号>");
  const keyword =
    args.flags.keyword === undefined
      ? undefined
      : stringFlag(args.flags, "keyword", "--keyword <节点名称>");
  const nodes = (graph.nodes ?? []).filter(
    (node) =>
      (!kind || kind === (node.type === "group" ? "group" : node.data?.kind)) &&
      (!group || node.parentId === group) &&
      (!keyword || node.data?.label?.toLowerCase().includes(keyword.toLowerCase())),
  );
  emit(
    ctx,
    { ...version, nodes },
    nodes
      .map((node) => `${node.id}\t${node.data?.kind ?? node.type ?? ""}\t${node.data?.label ?? ""}`)
      .join("\n") || "没有符合条件的节点",
  );
}

/** 显式传入任一版本参数时，协作快照失效必须重新读取，禁止切换成个人操作。 */
async function structureSnapshot(ctx: Ctx, code: string, args: Args) {
  const snapshot = await tryCollaboration(ctx, code);
  if (snapshot) return loadEdit(ctx, code, args, snapshot);
  if (ctx.automation || args.flags.epoch !== undefined || args.flags.revision !== undefined) {
    throw new CollaborationError(
      30018,
      "协作会话已变更，请重新读取当前协作会话",
      409,
      "epoch_expired",
    );
  }
  return null;
}
export async function canvasNodeMove(ctx: Ctx, args: Args): Promise<void> {
  const [code, id] = args.positional;
  if (!code || !id)
    throw new APIError(
      -1,
      "用法：canvas node move <画布> <节点> --at x,y [--group 分组|none] [--epoch N --revision N]",
      2,
    );
  const at = position(args);
  const snapshot = await structureSnapshot(ctx, code, args);
  if (!snapshot) {
    await commitPersonalStructure(ctx, code, (graph) => {
      const node = namedNode(graph, id);
      const ops: Array<Record<string, unknown>> = [];

      const label = node.type === "group" ? "分组" : kindName(node.data?.kind);
      const lines = [
        `~ 移动${label} ${id}${node.data?.label ? `「${node.data.label}」` : ""}`,
        `  位置 ${at.x},${at.y}`,
      ];
      if (args.flags.group !== undefined) {
        if (node.type === "group") throw new APIError(-1, "分组不能嵌套", 2);
        const group = stringFlag(args.flags, "group", "--group <分组|none>");
        if (group !== "none" && namedNode(graph, group).type !== "group")
          throw new APIError(-1, "目标节点不是分组", 2);
        const oldParent = typeof node.parentId === "string" ? node.parentId : "";
        const nextParent = group === "none" ? "" : group;
        if (oldParent !== nextParent) {
          if (oldParent) ops.push({ op: "set_group", id: oldParent, removeMembers: [id] });
          if (nextParent) ops.push({ op: "set_group", id: nextParent, addMembers: [id] });

          lines.push(nextParent ? `  移入分组 ${nextParent}` : "  移出分组");
        }
      }
      ops.push({ op: "move", id, position: at });
      return { ops, lines };
    });
    return;
  }

  const graph = snapshot.canvas.payload_json ?? {};
  const node = namedNode(graph, id);
  const fields: Record<string, unknown> = { position: at };
  if (args.flags.group !== undefined) {
    if (node.type === "group") throw new APIError(-1, "分组不能嵌套", 2);
    const group = stringFlag(args.flags, "group", "--group <分组|none>");
    if (group !== "none" && namedNode(graph, group).type !== "group")
      throw new APIError(-1, "目标节点不是分组", 2);
    fields.parentId = group === "none" ? null : group;
  }
  return confirmEdit(ctx, snapshot, { kind: node.type === "group" ? "group" : "node", id, fields });
}

function canvasPosition(node: CanvasNode | undefined) {
  return { x: node?.position?.x ?? 0, y: node?.position?.y ?? 0 };
}

function nodeSize(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function arrangeNodes(graph: Graph, ids: string[], mode: "row" | "column" | "grid" | "auto") {
  const entries = ids.map((id) => {
    const node = namedNode(graph, id);
    if (node.type === "group") throw new APIError(-1, "请指定组内要整理的普通节点", 2);
    const local = canvasPosition(node);
    const parent = canvasPosition(graph.nodes?.find((item) => item.id === node.parentId));
    return {
      id,
      parent,
      x: local.x + parent.x,
      y: local.y + parent.y,
      ...(mode === "auto"
        ? nodeFrameSize(node)
        : { width: nodeSize(node.width, 576), height: nodeSize(node.height, 324) }),
    };
  });
  if (mode === "auto") return autoArrange(entries, graph);
  const left = Math.min(...entries.map(({ x }) => x));
  const top = Math.min(...entries.map(({ y }) => y));
  entries.sort((a, b) => (mode === "row" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
  const columns =
    mode === "row" ? entries.length : mode === "column" ? 1 : Math.ceil(Math.sqrt(entries.length));
  const widths: number[] = [];
  const heights: number[] = [];
  const placements = entries.map((node, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    widths[col] = Math.max(widths[col] ?? 0, node.width);
    heights[row] = Math.max(heights[row] ?? 0, node.height);
    return { ...node, col, row };
  });
  const starts = (sizes: number[], start: number, gap: number) =>
    sizes.map((size) => {
      const coordinate = start;
      start += size + gap;
      return coordinate;
    });
  const xs = starts(widths, left, 120);
  const ys = starts(heights, top, 80);
  return placements.map(({ id, parent, col, row }): CollaborationChange => ({
    kind: "node",
    id,
    fields: { position: { x: xs[col]! - parent.x, y: ys[row]! - parent.y } },
  }));
}

export async function canvasNodeArrange(ctx: Ctx, args: Args): Promise<void> {
  const [code, ...selection] = args.positional;
  const ids = [...new Set(selection)];
  const usage =
    "用法：canvas node arrange <画布> <节点...> --mode row|column|grid|auto [--epoch N --revision N]";
  if (!code || ids.length < 2 || ids.length > 100) throw new APIError(-1, usage, 2);
  const mode = stringFlag(args.flags, "mode", usage);
  if (mode !== "row" && mode !== "column" && mode !== "grid" && mode !== "auto")
    throw new APIError(-1, usage, 2);
  const snapshot = await structureSnapshot(ctx, code, args);
  if (!snapshot) {
    if (ids.length > 30)
      throw new APIError(-1, "个人画布一次最多排列 30 个节点，请分批处理或改用协作画布", 2);
    await commitPersonalStructure(ctx, code, (graph) => {
      const changes = arrangeNodes(graph, ids, mode);
      const ops = changes.map((change) => {
        const point = change.fields?.position as { x: number; y: number };
        return { op: "move", id: change.id, position: point };
      });
      const lines = [
        `~ 排列 ${ids.length} 个节点（${mode}）`,
        ...changes.map((change) => {
          const point = change.fields?.position as { x: number; y: number };
          return `  ${change.id} → ${point.x},${point.y}`;
        }),
      ];
      return { ops, lines };
    });
    return;
  }

  return commitStructure(
    ctx,
    snapshot,
    arrangeNodes(snapshot.canvas.payload_json ?? {}, ids, mode),
    true,
  );
}

function duplicateData(source: CanvasNode, graph: Graph) {
  const { kind, text, prompt, model, params } = source.data ?? {};
  if (!kind || !["script", "image", "video", "audio"].includes(kind)) {
    throw new APIError(-1, "复制支持文本、图片、视频和音频节点", 2);
  }
  const labels = new Set(graph.nodes?.map((node) => node.data?.label));
  const base = (source.data?.label || kind).replace(/\s副本[一二三四五六七八九十\d]*$/, "");
  let label = `${[...base].slice(0, 37).join("")} 副本`;
  for (let number = 2; labels.has(label); number++) {
    const suffix = ` 副本${number}`;
    label = `${[...base].slice(0, 40 - suffix.length).join("")}${suffix}`;
  }
  const options = Object.fromEntries(
    Object.entries(params ?? {}).filter(([key, value]) => {
      const name = key.toLowerCase();
      if (
        Object.hasOwn(source.data?.paramAssets ?? {}, key) ||
        [
          "prompt",
          "images",
          "videos",
          "audios",
          "src",
          "__proto__",
          "constructor",
          "prototype",
        ].includes(name) ||
        /url$|assetid|storagekey|secret|token/.test(name)
      )
        return false;
      return (
        typeof value === "boolean" ||
        typeof value === "number" ||
        (typeof value === "string" &&
          !value.includes("/files/") &&
          !/^(asset:\/\/|blob:|data:)/.test(value))
      );
    }),
  );
  const references = currentManualReferences(source);
  return {
    kind,
    label,
    text,
    prompt,
    model,
    ...(Object.keys(options).length ? { params: options } : {}),
    ...(Object.keys(references).length ? { manualReferences: references } : {}),
  };
}

function duplicatePosition(graph: Graph, source: CanvasNode) {
  const nodes = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  const bounds = (node: CanvasNode) => {
    const origin = canvasPosition(node);
    const parent = canvasPosition(
      typeof node.parentId === "string" ? nodes.get(node.parentId) : undefined,
    );
    return {
      x: origin.x + parent.x,
      y: origin.y + parent.y,
      width: nodeSize(node.width, 280),
      height: nodeSize(node.height, 220),
    };
  };
  const origin = bounds(source);
  const taken = Array.from(nodes.values(), bounds);
  for (let index = 0; index <= 200; index++) {
    const x = origin.x + ((index % 4) + 1) * (origin.width + 40);
    const y = origin.y + Math.floor(index / 4) * (origin.height + 40);
    if (
      index === 200 ||
      !taken.some(
        (node) =>
          x < node.x + node.width + 40 &&
          node.x < x + origin.width + 40 &&
          y < node.y + node.height + 40 &&
          node.y < y + origin.height + 40,
      )
    ) {
      return { x, y };
    }
  }
}

function personalDuplicateData(source: CanvasNode, graph: Graph) {
  const { manualReferences, ...base } = duplicateData(source, graph);
  const data = source.data;
  if (data?.kind !== "script") delete base.text;
  const activePrompt = objectRecord(data?.params)?.prompt;
  if (typeof activePrompt === "string") base.prompt = activePrompt;
  const filedImageRefs = filteredFilingRefs(graph, source.id, data);
  const params: Record<string, unknown> = { ...base.params };
  const paramAssets: Record<string, unknown> = {};
  if (typeof activePrompt === "string") params.prompt = activePrompt;
  const assets = source.data?.paramAssets;
  for (const key of referenceTypes) {
    const references = manualReferences?.[key];
    if (!references?.length) continue;
    params[key] = references.map(({ assetId }) => assetId);
    for (const { assetId } of references) {
      const asset =
        assets && typeof assets === "object"
          ? (assets as Record<string, unknown>)[assetId]
          : undefined;
      if (asset && typeof asset === "object") paramAssets[assetId] = asset;
    }
  }
  return {
    ...base,
    ...(filedImageRefs ? { filedImageRefs } : {}),
    ...(Object.keys(params).length ? { params } : {}),
    ...(Object.keys(paramAssets).length ? { paramAssets } : {}),
  };
}

async function personalNodeDuplicate(
  ctx: Ctx,
  code: string,
  sourceId: string,
  args: Args,
): Promise<void> {
  requireInteractive(ctx, "复制节点", "请在终端核对副本、位置与入边。");
  const canvas = await loadPersonalCanvas(ctx, code);
  const graph = canvas.payload_json ?? {};
  const source = namedNode(graph, sourceId);
  if (source.type === "group") throw new APIError(-1, "不能复制组框", 2);
  const id = randomUUID();
  const data = personalDuplicateData(source, graph);
  const at =
    args.flags.at === undefined ? personalDuplicatePosition(graph, source) : position(args);
  const node: CanvasNode = { id, type: source.type ?? "canvas", position: at, data };
  const sources = new Set(graph.nodes?.filter((n) => n.type !== "group").map((n) => n.id));
  const edges: CanvasEdge[] = (graph.edges ?? [])
    .filter(
      (edge) => edge.target === source.id && edge.source !== source.id && sources.has(edge.source),
    )
    .map((edge) => {
      const copy: CanvasEdge = { id: randomUUID(), source: edge.source, target: id };
      if (edge.sourceHandle !== undefined) copy.sourceHandle = edge.sourceHandle;
      if (edge.targetHandle !== undefined) copy.targetHandle = edge.targetHandle;
      return copy;
    });
  const lines = [
    `+ 复制${kindName(data.kind)}节点 ${sourceId}${source.data?.label ? `「${source.data.label}」` : ""} → ${id}`,
    `  标题「${String(data.label ?? "")}」`,
    `  位置 ${at.x},${at.y}`,
  ];
  if (edges.length) lines.push(`  同时复制 ${edges.length} 条入边`);
  announcePersonal(ctx, canvas, code, lines);
  await askYes(ctx, "确认执行？输入 yes 回车，其它任意输入取消：", "已取消，画布未修改");
  const result = await commitPersonalInput(ctx, code, canvas, { nodeAppend: { node, edges } });
  emit(
    ctx,
    { revision: result.revision, nodeId: id, position: at, edgeIds: edges.map((edge) => edge.id) },
    `已保存，版本 ${result.revision}`,
  );
}

export async function canvasNodeDuplicate(ctx: Ctx, args: Args): Promise<void> {
  const [code, sourceId] = args.positional;
  const usage = "用法：canvas node duplicate <画布> <节点> [--epoch N --revision N] [--at x,y]";
  if (!code || !sourceId || args.positional.length !== 2) throw new APIError(-1, usage, 2);
  if (
    args.flags.epoch === undefined &&
    args.flags.revision === undefined &&
    !ctx.automation &&
    !(await tryCollaboration(ctx, code))
  )
    return personalNodeDuplicate(ctx, code, sourceId, args);
  const snapshot = await loadEdit(ctx, code, args);
  const graph = snapshot.canvas.payload_json ?? {};
  const source = namedNode(graph, sourceId);
  const id = randomUUID();
  const data = duplicateData(source, graph);
  const at = args.flags.at === undefined ? duplicatePosition(graph, source) : position(args);
  const changes: CollaborationChange[] = [
    { kind: "node", id, action: "create", value: { position: at, data } },
  ];
  for (const edge of graph.edges ?? []) {
    if (edge.target !== source.id) continue;
    const { source: upstream, sourceHandle, targetHandle } = edge;
    changes.push({
      kind: "edge",
      id: randomUUID(),
      action: "create",
      value: { source: upstream, target: id, sourceHandle, targetHandle },
    });
  }
  return commitStructure(ctx, snapshot, changes, true);
}

const referenceMediaTypes: Record<(typeof referenceTypes)[number], string> = {
  images: "image",
  videos: "video",
  audios: "audio",
};

/** 已知素材类型与目标参考口不匹配时提前拒绝；元数据里没有类型的素材留给服务端校验。 */
function validateManualReferenceTypes(
  manual: Record<string, Array<{ assetId: string }>>,
  paramAssets: unknown,
) {
  const assets = objectRecord(paramAssets) ?? {};
  for (const key of referenceTypes) {
    for (const { assetId } of manual[key] ?? []) {
      const mediaType = objectRecord(assets[assetId])?.mediaType;
      if (typeof mediaType === "string" && mediaType && mediaType !== referenceMediaTypes[key]) {
        throw new APIError(-1, `素材 ${assetId} 是 ${mediaType} 类型，不能作为 ${key} 参考素材`, 2);
      }
    }
  }
}

function referenceSummary(manual: Record<string, Array<{ assetId: string }>>): string {
  const parts = referenceTypes.flatMap((key) => {
    const list = manual[key];
    return list?.length ? [`${key}: ${list.map(({ assetId }) => assetId).join(", ")}`] : [];
  });
  return parts.join("；") || "无";
}

function applyPersonalReferences(
  node: CanvasNode,
  manual: Record<string, Array<{ assetId: string }>>,
  graph: Graph,
): CanvasNodeData {
  const data: CanvasNodeData = { ...node.data };
  const params: Record<string, unknown> =
    data.params && typeof data.params === "object" && !Array.isArray(data.params)
      ? { ...(data.params as Record<string, unknown>) }
      : {};
  const sourceAssets =
    data.paramAssets && typeof data.paramAssets === "object" && !Array.isArray(data.paramAssets)
      ? (data.paramAssets as Record<string, unknown>)
      : {};
  const paramAssets: Record<string, unknown> = { ...sourceAssets };
  const previous = currentManualReferences(node);
  for (const key of referenceTypes) {
    for (const { assetId } of previous[key] ?? []) delete paramAssets[assetId];
    delete params[key];
    const next = manual[key];
    if (!next?.length) continue;
    params[key] = next.map(({ assetId }) => assetId);
    for (const { assetId } of next) {
      if (Object.hasOwn(sourceAssets, assetId)) paramAssets[assetId] = sourceAssets[assetId];
    }
  }
  data.params = params;
  if (Object.keys(paramAssets).length) data.paramAssets = paramAssets;
  else delete data.paramAssets;
  delete data.manualReferences;
  const filingRefs = filteredFilingRefs(graph, node.id, data);
  if (filingRefs) data.filedImageRefs = filingRefs;
  return data;
}

async function personalNodeRefsWrite(
  ctx: Ctx,
  code: string,
  id: string,
  args: Args,
): Promise<void> {
  const usage = "用法：canvas node refs <画布> <节点> [--input 文件 [--epoch N --revision N]]";
  requireInteractive(ctx, "修改参考素材", "请在终端核对节点与参考素材。");
  const manual = manualReferences(readJSONFile(stringFlag(args.flags, "input", usage)));
  const canvas = await loadPersonalCanvas(ctx, code);
  const graph = canvas.payload_json ?? {};
  const node = namedNode(graph, id);
  if (node.type === "group") throw new APIError(-1, "请选择普通节点", 2);
  validateManualReferenceTypes(manual, node.data?.paramAssets);
  const lines = [
    `~ 设置节点 ${id}${node.data?.label ? `「${node.data.label}」` : ""} 的手动参考素材`,
    `  当前参考：${referenceSummary(currentManualReferences(node))}`,
    `替换后：${referenceSummary(manual)}`,
  ];
  announcePersonal(ctx, canvas, code, lines);
  await askYes(ctx, "确认执行？输入 yes 回车，其它任意输入取消：", "已取消，画布未修改");
  const updated = applyPersonalReferences(node, manual, graph);
  const oldParams = objectRecord(node.data?.params) ?? {};
  const newParams = objectRecord(updated.params) ?? {};
  const paramFields: Record<string, unknown> = {};
  const paramDelete: string[] = [];
  for (const key of referenceTypes) {
    if (Object.hasOwn(newParams, key)) paramFields[key] = newParams[key];
    else if (Object.hasOwn(oldParams, key)) paramDelete.push(key);
  }
  const fields: Record<string, unknown> = {};
  const deletes = ["manualReferences"];
  if (updated.paramAssets !== undefined) fields.paramAssets = updated.paramAssets;
  else deletes.push("paramAssets");
  if (Array.isArray(updated.filedImageRefs)) fields.filedImageRefs = updated.filedImageRefs;
  const result = await commitPersonalInput(ctx, code, canvas, {
    dataPatch: {
      id,
      ...(Object.keys(fields).length ? { fields } : {}),
      delete: deletes,
      ...(Object.keys(paramFields).length ? { paramFields } : {}),
      ...(paramDelete.length ? { paramDelete } : {}),
    },
  });
  emit(ctx, { revision: result.revision, nodeId: id, manual }, `已保存，版本 ${result.revision}`);
}
export async function canvasNodeRefs(ctx: Ctx, args: Args): Promise<void> {
  const [code, id] = args.positional;
  const usage = "用法：canvas node refs <画布> <节点> [--input 文件 [--epoch N --revision N]]";
  if (!code || !id || args.positional.length !== 2) throw new APIError(-1, usage, 2);
  const writing = args.flags.input !== undefined;
  const scoped =
    ctx.automation || args.flags.epoch !== undefined || args.flags.revision !== undefined;
  const snapshot = scoped
    ? writing
      ? await loadEdit(ctx, code, args)
      : await getCollaboration(ctx, code)
    : await tryCollaboration(ctx, code);
  if (writing && !snapshot) return personalNodeRefsWrite(ctx, code, id, args);
  if (writing && !scoped)
    throw new APIError(-1, "请先读取当前画布，再指定 --epoch 和 --revision", 2);
  const canvas = snapshot?.canvas ?? (await loadPersonalCanvas(ctx, code));
  const graph = canvas.payload_json ?? {};
  const node = namedNode(graph, id);
  if (node.type === "group") throw new APIError(-1, "请选择普通节点", 2);
  if (writing && snapshot) {
    const manual = manualReferences(readJSONFile(stringFlag(args.flags, "input", usage)));
    return confirmEdit(ctx, snapshot, {
      kind: "node",
      id,
      fields: { "data.manualReferences": manual },
    });
  }
  const nodes = new Map((graph.nodes ?? []).map((item) => [item.id, item.data]));
  const linked = (graph.edges ?? []).flatMap((edge) => {
    if (edge.target !== id || !nodes.has(edge.source)) return [];
    const data = nodes.get(edge.source);
    return [{ edgeId: edge.id, nodeId: edge.source, kind: data?.kind, label: data?.label }];
  });
  const result = {
    ...(snapshot ? { epoch: String(snapshot.epoch) } : {}),
    revision: String(canvas.revision),
    linked,
    manual: currentManualReferences(node),
  };
  emit(ctx, result, JSON.stringify(result, null, 2));
}

export async function canvasEdge(ctx: Ctx, args: Args): Promise<void> {
  const [action, code, id, source, target] = args.positional;
  if (!code || (!id && action !== "add") || (action !== "add" && action !== "rm")) {
    throw new APIError(
      -1,
      "用法：canvas edge add|rm <画布> <连线ID> [来源节点 目标节点] --epoch N --revision N",
      2,
    );
  }
  const snapshot = await loadEdit(ctx, code, args);
  const graph = snapshot.canvas.payload_json ?? {};
  if (action === "rm") {
    const edge = graph.edges?.find((entry) => entry.id === id);
    if (!edge) throw new APIError(-1, `画布上没有连线 ${id}`, 2);
    requireInteractive(ctx, "删除连线", "请在终端核对连线与端点。");
    ctx.stderr(`将删除连线 ${id}（${edge.source} → ${edge.target}）。`);
    await askYes(ctx, "输入 yes 确认删除：", "已取消删除连线");
    return confirmEdit(ctx, snapshot, { kind: "edge", id, action: "delete" }, true);
  }
  if (
    !source ||
    !target ||
    source === target ||
    [source, target].some((endpoint) => namedNode(graph, endpoint).type === "group")
  ) {
    throw new APIError(-1, "连线需要两个不同的普通节点", 2);
  }
  const value: Record<string, unknown> = { source, target };
  for (const [name, flag] of [
    ["sourceHandle", "source-handle"],
    ["targetHandle", "target-handle"],
  ] as const) {
    if (args.flags[flag] !== undefined)
      value[name] = stringFlag(args.flags, flag, `--${flag} <端口>`);
  }
  return confirmEdit(ctx, snapshot, { kind: "edge", id, action: "create", value });
}

export async function canvasGroup(ctx: Ctx, args: Args): Promise<void> {
  const [action, code, id] = args.positional;
  if (
    !code ||
    (!id && action !== "add") ||
    (action !== "add" && action !== "set" && action !== "rm")
  ) {
    throw new APIError(
      -1,
      "用法：canvas group add|set|rm <画布> [分组ID] [--label 名称] [--at x,y] [--width N --height N] [--epoch N --revision N]",
      2,
    );
  }
  const snapshot = await structureSnapshot(ctx, code, args);
  if (!snapshot) return personalCanvasGroup(ctx, code, action, id ?? "", args);
  if (!id) throw new APIError(-1, "协作画布需要提供分组 ID", 2);
  const graph = snapshot.canvas.payload_json ?? {};
  if (action !== "add" && namedNode(graph, id).type !== "group")
    throw new APIError(-1, "目标不是分组", 2);
  if (action === "rm") {
    requireInteractive(ctx, "删除分组", "请在终端核对分组和成员。");
    const members = (graph.nodes ?? []).filter((node) => node.parentId === id);
    ctx.stderr(`将删除分组 ${id}，组内 ${members.length} 个节点会脱离分组并保留。`);
    await askYes(ctx, "输入 yes 确认删除：", "已取消删除分组");
    return confirmEdit(ctx, snapshot, { kind: "group", id, action: "delete" }, true);
  }
  const fields: Record<string, unknown> = {};
  if (args.flags.at !== undefined) fields.position = position(args);
  for (const dimension of ["width", "height"]) {
    const size = intFlag(args.flags, dimension, undefined, { min: 0, max: 1e6 });
    if (size !== undefined) fields[dimension] = size;
  }
  if (action === "add") {
    fields.position ??= { x: 0, y: 0 };
    fields.data = {
      label:
        args.flags.label === undefined
          ? "分组"
          : stringFlag(args.flags, "label", "--label <分组名称>"),
    };
    return confirmEdit(ctx, snapshot, { kind: "group", id, action: "create", value: fields });
  }
  if (args.flags.label !== undefined)
    fields["data.label"] = stringFlag(args.flags, "label", "--label <分组名称>");
  if (!Object.keys(fields).length)
    throw new APIError(-1, "请指定需要更新的分组名称、位置或大小", 2);
  return confirmEdit(ctx, snapshot, { kind: "group", id, fields });
}

async function personalCanvasGroup(
  ctx: Ctx,
  code: string,
  action: "add" | "set" | "rm",
  id: string,
  args: Args,
): Promise<void> {
  // 个人画布的节点接口按内容计算组框并分配编号，不能静默丢弃用户指定的参数。
  if (action === "rm")
    throw new APIError(-1, "个人画布请在画布中解组。仅需移出成员可用 node move --group none。", 2);
  if (action === "add" && id)
    throw new APIError(-1, "个人画布的分组 ID 由服务端自动分配，请省略分组 ID。", 2);
  if (args.flags.width !== undefined || args.flags.height !== undefined)
    throw new APIError(-1, "个人画布的组框尺寸随成员自动调整，请去掉 --width 和 --height。", 2);
  await commitPersonalStructure(ctx, code, (graph) => {
    if (action === "add") {
      const label =
        args.flags.label === undefined
          ? "分组"
          : stringFlag(args.flags, "label", "--label <分组名称>");
      const op: Record<string, unknown> = { op: "create_group", label };
      const lines = [`+ 新建分组「${label}」`];
      if (args.flags.at !== undefined) {
        const at = position(args);
        op.position = at;
        lines.push(`  位置 ${at.x},${at.y}`);
      }
      return { ops: [op], lines };
    }
    const node = namedNode(graph, id);
    if (node.type !== "group") throw new APIError(-1, "目标不是分组", 2);
    const ops: Array<Record<string, unknown>> = [];
    const lines = [`~ 修改分组 ${id}${node.data?.label ? `「${node.data.label}」` : ""}`];
    if (args.flags.label !== undefined) {
      const label = stringFlag(args.flags, "label", "--label <分组名称>");
      ops.push({ op: "set_group", id, label });
      lines.push(`  标题 → ${label}`);
    }
    if (args.flags.at !== undefined) {
      const at = position(args);
      ops.push({ op: "move", id, position: at });
      lines.push(`  位置 → ${at.x},${at.y}`);
    }
    if (!ops.length) throw new APIError(-1, "请指定需要更新的分组名称或位置", 2);
    return { ops, lines };
  });
}
