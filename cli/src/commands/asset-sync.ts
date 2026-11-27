// asset sync <目录>：把本地梳理好的资产目录整体灌进个人资产库，可反复执行不产生重复条目。
//
// 目录约定：一级子目录 = 文件夹名，文件名去扩展名 = 库内名称。
// 也就是说「文件名就是命名规范」——想改库里显示的名字，改本地文件名即可，不额外维护映射表。
//
// 对账判据只能是「原始文件名 + 字节数」：素材视图没有 sha256，服务端也不给内容摘要。
// 动作只有建文件夹 / 上传 / 移动归类 / 规范命名四种；库里多出来但本地没有的，只报告，永不删除。
import fs from "node:fs";
import path from "node:path";

import { APIError, request } from "../client.ts";
import type { Args, Ctx } from "../types.ts";
import type { AssetFolderView, AssetLibraryItemView } from "./asset-library.ts";
import { MIME_BY_EXT, addLibraryItem, performUpload } from "./asset.ts";
import { baseOf, emit, requireToken } from "./shared.ts";

/** 本地待同步的一个文件。 */
interface LocalAsset {
  abs: string;
  rel: string;
  folder: string | null;
  fileName: string;
  name: string;
  size: number;
}

interface LocalScan {
  files: LocalAsset[];
  folders: string[];
}

interface RemoteItem {
  item: AssetLibraryItemView;
  key: string;
}

/** 同步计划：dry-run 与 apply 共用，apply 只是照着做。 */
interface SyncPlan {
  createFolders: string[];
  uploads: LocalAsset[];
  moves: { item: AssetLibraryItemView; file: LocalAsset }[];
  renames: { item: AssetLibraryItemView; to: string }[];
  missingLocal: string[];
}

/** 远端认同一份文件只能靠「原始文件名 + 字节数」。 */
function remoteKey(fileName: string, size: number): string {
  return `${fileName}\u0000${size}`;
}

/** 一级子目录即文件夹；根目录下的文件 folder 为 null。 */
function scanLocal(dir: string, only: string): LocalScan {
  const files: LocalAsset[] = [];
  const folders = new Set<string>();
  const collect = (abs: string, folder: string | null): void => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        if (folder) continue; // 只认一级子目录，更深的层级会平铺到同一个文件夹
        if (only && entry.name !== only) continue;
        folders.add(entry.name);
        collect(child, entry.name);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!MIME_BY_EXT[path.extname(entry.name).toLowerCase()]) continue;
      if (only && folder !== only) continue;
      files.push({
        abs: child,
        rel: path.relative(dir, child),
        folder,
        fileName: entry.name,
        name: path.basename(entry.name, path.extname(entry.name)),
        size: fs.statSync(child).size,
      });
    }
  };
  collect(dir, null);
  return { files, folders: [...folders].sort() };
}

async function fetchFolders(ctx: Ctx, base: string, token: string): Promise<AssetFolderView[]> {
  const data = await request<{ items?: AssetFolderView[] }>({
    base,
    token,
    method: "GET",
    path: "/asset-folders",
    fetchImpl: ctx.fetchImpl,
  });
  return data.items ?? [];
}

/** 拉全部库条目（按 folder_id=all 翻页），一次拿全才能做集合对账。 */
async function fetchAllItems(
  ctx: Ctx,
  base: string,
  token: string,
): Promise<AssetLibraryItemView[]> {
  const items: AssetLibraryItemView[] = [];
  let cursor = "";
  for (;;) {
    const query = new URLSearchParams({ folder_id: "all", limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const page = await request<{ items?: AssetLibraryItemView[]; next_cursor?: string }>({
      base,
      token,
      method: "GET",
      path: `/asset-library/items?${query.toString()}`,
      fetchImpl: ctx.fetchImpl,
    });
    items.push(...(page.items ?? []));
    cursor = page.next_cursor ?? "";
    if (!cursor) return items;
  }
}

/** 建索引：同一份素材可能被加过两次库，只认第一条，多余的靠缺本地报告点出来。 */
function indexRemote(items: AssetLibraryItemView[]): Map<string, RemoteItem> {
  const index = new Map<string, RemoteItem>();
  for (const item of items) {
    const key = remoteKey(item.asset?.file_name ?? "", item.asset?.byte_size ?? -1);
    if (!index.has(key)) index.set(key, { item, key });
  }
  return index;
}

function buildPlan(
  scan: LocalScan,
  folders: AssetFolderView[],
  items: AssetLibraryItemView[],
): SyncPlan {
  const folderByName = new Map(folders.map((f) => [f.name, f]));
  const remote = indexRemote(items);
  const plan: SyncPlan = {
    createFolders: [],
    uploads: [],
    moves: [],
    renames: [],
    missingLocal: [],
  };

  for (const name of scan.folders) {
    if (!folderByName.has(name)) plan.createFolders.push(name);
  }

  const localKeys = new Set<string>();
  for (const file of scan.files) {
    const key = remoteKey(file.fileName, file.size);
    localKeys.add(key);
    const hit = remote.get(key);
    if (!hit) {
      plan.uploads.push(file);
      continue;
    }
    const targetFolderId = file.folder ? (folderByName.get(file.folder)?.id ?? null) : null;
    const known = !file.folder || folderByName.has(file.folder);
    if (known && (targetFolderId ?? null) !== (hit.item.folder_id ?? null)) {
      plan.moves.push({ item: hit.item, file });
    }
    if ((hit.item.name || "").trim() !== file.name) {
      plan.renames.push({ item: hit.item, to: file.name });
    }
  }

  for (const item of items) {
    const key = remoteKey(item.asset?.file_name ?? "", item.asset?.byte_size ?? -1);
    if (localKeys.has(key)) continue;
    const folderName = folders.find((f) => f.id === item.folder_id)?.name ?? "（根目录）";
    plan.missingLocal.push(`${folderName}/${item.name || item.asset?.file_name || "?"}`);
  }
  return plan;
}

function planLines(plan: SyncPlan, total: number): string[] {
  const lines = [
    `本地 ${total} 个文件 → 新建文件夹 ${plan.createFolders.length}、上传 ${plan.uploads.length}、移动 ${plan.moves.length}、改名 ${plan.renames.length}`,
  ];
  if (plan.createFolders.length)
    lines.push("", "新建文件夹：", ...plan.createFolders.map((n) => `  + ${n}`));
  if (plan.uploads.length) {
    lines.push("", "上传：");
    for (const f of plan.uploads) lines.push(`  ${f.rel} → 「${f.name}」`);
  }
  if (plan.moves.length) {
    lines.push("", "移动归类：");
    for (const m of plan.moves)
      lines.push(`  ${m.file.fileName} → 文件夹「${m.file.folder || "根目录"}」`);
  }
  if (plan.renames.length) {
    lines.push("", "规范命名：");
    for (const r of plan.renames)
      lines.push(`  ${r.item.name || r.item.asset?.file_name} → 「${r.to}」`);
  }
  if (plan.missingLocal.length) {
    lines.push(
      "",
      `库里多出来（本地没有，只列出，不删除）：${plan.missingLocal.length} 条`,
      ...plan.missingLocal.slice(0, 20).map((m) => `  · ${m}`),
    );
    if (plan.missingLocal.length > 20) lines.push(`  … 另有 ${plan.missingLocal.length - 20} 条`);
  }
  return lines;
}

/** 按计划写入；返回实际写入次数，0 就代表本来就对齐。 */
async function applyPlan(
  ctx: Ctx,
  base: string,
  token: string,
  plan: SyncPlan,
  folders: AssetFolderView[],
): Promise<number> {
  const folderByName = new Map(folders.map((f) => [f.name, f]));
  let writes = 0;

  for (const name of plan.createFolders) {
    const created = await request<AssetFolderView>({
      base,
      token,
      method: "POST",
      path: "/asset-folders",
      body: { name },
      fetchImpl: ctx.fetchImpl,
    });
    folderByName.set(name, created);
    writes += 1;
    ctx.stderr(`  建文件夹「${name}」→ ${created.id}`);
  }

  for (const file of plan.uploads) {
    const asset = await performUpload(ctx, {
      base,
      token,
      filePath: file.abs,
      fileName: file.fileName,
      size: file.size,
      mimeType: MIME_BY_EXT[path.extname(file.fileName).toLowerCase()],
    });
    if (asset.id === undefined) throw new APIError(-1, `上传 ${file.rel} 没有返回素材 id`, 1);
    const folderId = file.folder ? (folderByName.get(file.folder)?.id ?? null) : null;
    await addLibraryItem(ctx, base, token, asset.id, folderId, file.name);
    writes += 1;
    ctx.stderr(`  上传 ${file.rel} → 素材 ${asset.id}`);
  }

  for (const move of plan.moves) {
    const folderId = move.file.folder ? (folderByName.get(move.file.folder)?.id ?? null) : null;
    await request<AssetLibraryItemView>({
      base,
      token,
      method: "PATCH",
      path: `/asset-library/items/${encodeURIComponent(move.item.id)}`,
      body: { folder_id: folderId },
      fetchImpl: ctx.fetchImpl,
    });
    writes += 1;
    ctx.stderr(`  归类 ${move.file.fileName} → 「${move.file.folder || "根目录"}」`);
  }

  for (const rename of plan.renames) {
    await request<{ name?: string }>({
      base,
      token,
      method: "PATCH",
      path: `/asset-library/items/${encodeURIComponent(rename.item.id)}/name`,
      body: { name: rename.to },
      fetchImpl: ctx.fetchImpl,
    });
    writes += 1;
    ctx.stderr(`  改名 → 「${rename.to}」`);
  }
  return writes;
}

function driftOf(plan: SyncPlan): number {
  return plan.createFolders.length + plan.uploads.length + plan.moves.length + plan.renames.length;
}

/**
 * asset sync <目录> [--apply] [--check] [--only 文件夹]
 *
 * 默认 dry-run；--check 有漂移退出码 1（可挂进流程做门禁）；--apply 才写。
 * 永远不删除库里的东西：本地删了文件，重跑只会把它列进「库里多出来」。
 */
export async function assetSync(ctx: Ctx, args: Args): Promise<void> {
  const dirArg = args.positional[0];
  if (typeof dirArg !== "string" || !dirArg) {
    throw new APIError(-1, "用法：asset sync <目录> [--apply] [--check] [--only 文件夹]", 2);
  }
  const dir = path.resolve(dirArg);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new APIError(-1, `目录不存在：${dir}`, 2);
  }

  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const only = typeof args.flags.only === "string" ? args.flags.only : "";
  const scan = scanLocal(dir, only);
  if (!scan.files.length) throw new APIError(-1, `目录里没有可上传的图片 / 视频 / 音频：${dir}`, 2);

  const [folders, items] = await Promise.all([
    fetchFolders(ctx, base, token),
    fetchAllItems(ctx, base, token),
  ]);
  const plan = buildPlan(scan, folders, items);
  const drift = driftOf(plan);

  if (ctx.json) {
    emit(ctx, { drift, plan: { ...plan, uploads: plan.uploads.map((f) => f.rel) } }, "");
  } else {
    const lines = planLines(plan, scan.files.length);
    if (drift === 0) lines.push("", "本地与资产库已对齐，无需写入。");
    else if (!args.flags.apply && !args.flags.check)
      lines.push("", "这是 dry-run。确认无误后加 --apply 写入。");
    emit(ctx, null, lines.join("\n"));
  }

  if (args.flags.check) {
    if (drift > 0) process.exitCode = 1;
    return;
  }
  if (!args.flags.apply || drift === 0) return;

  const writes = await applyPlan(ctx, base, token, plan, folders);
  ctx.stderr(`完成，共 ${writes} 次写入。重跑一次可验证幂等（应显示无需写入）。`);
}
