// 个人资产库：文件夹与库条目的增删改查。
//
// 这组命令的存在理由：素材的「上传」只是一个动作，真正的工作量在归类、改名和对账。
// 网页上做这些要一张张点，批量梳理过的资产（角色图、场景图、道具图）根本没法搬进来。
//
// 文件夹名在同一账号内唯一（服务端 64002 重名冲突），所以命令里可以直接用名称引用，
// 不必让人去记十六进制 id。
import { APIError, request } from "../client.ts";
import type { Args, Ctx } from "../types.ts";
import { askYes, baseOf, emit, requireInteractive, requireToken } from "./shared.ts";

/** 文件夹视图：id 是十六进制串，不是数字。 */
export interface AssetFolderView {
  id: string;
  name: string;
  item_count?: number;
  [key: string]: unknown;
}

/** 库条目视图。 */
export interface AssetLibraryItemView {
  id: string;
  name?: string;
  folder_id?: string | null;
  asset?: {
    id?: number;
    file_name?: string;
    byte_size?: number;
    kind?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

interface AssetLibraryItemPage {
  items?: AssetLibraryItemView[];
  next_cursor?: string;
}

/** 根目录的几种写法，避免有人把 "root" 当成文件夹名去查。 */
const ROOT_ALIASES = new Set(["", "root", "/"]);

function requireFolderName(args: Args, usage: string, index = 0): string {
  const name = args.positional[index];
  if (typeof name !== "string" || !name.trim()) throw new APIError(-1, usage, 2);
  return name.trim();
}

function requireItemID(args: Args, usage: string, index = 0): string {
  const id = args.positional[index];
  if (typeof id !== "string" || !id.trim()) throw new APIError(-1, usage, 2);
  return id.trim();
}

async function loadFolders(ctx: Ctx, base: string, token: string): Promise<AssetFolderView[]> {
  const data = await request<{ items?: AssetFolderView[] }>({
    base,
    token,
    method: "GET",
    path: "/asset-folders",
    fetchImpl: ctx.fetchImpl,
  });
  return data.items ?? [];
}

/**
 * 把「文件夹名称 / 十六进制 id / root」解析成接口要的 folder_id。
 * 名称优先：文件夹名唯一，人写名称比记 id 可靠；查不到才当 id 试。
 */
export async function resolveFolderId(
  ctx: Ctx,
  base: string,
  token: string,
  ref: string,
): Promise<string | null> {
  const trimmed = (ref || "").trim();
  if (ROOT_ALIASES.has(trimmed)) return null;
  const folders = await loadFolders(ctx, base, token);
  const hit = folders.find((f) => f.name === trimmed) ?? folders.find((f) => f.id === trimmed);
  if (hit) return hit.id;
  const names = folders.map((f) => f.name);
  const hint = names.length ? `已有：${names.join("、")}` : "当前还没有任何文件夹";
  throw new APIError(-1, `找不到文件夹「${trimmed}」，${hint}`, 2);
}

function folderNameOf(folders: AssetFolderView[], id: string | null | undefined): string {
  if (!id) return "根目录";
  return folders.find((f) => f.id === id)?.name ?? id;
}

function sizeText(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "0B";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** asset folders：列全部文件夹与条目数。 */
export async function assetFolders(ctx: Ctx): Promise<void> {
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const folders = await loadFolders(ctx, base, token);
  const human = folders.length
    ? folders.map((f) => `${f.name}\t${f.item_count ?? 0} 个\t${f.id}`).join("\n")
    : "还没有文件夹。用 asset folder add <名称> 新建。";
  emit(ctx, { items: folders }, human);
}

/** asset folder add <名称>：新建文件夹，201 已在库里算成功。 */
export async function assetFolderAdd(ctx: Ctx, args: Args): Promise<void> {
  const name = requireFolderName(args, "用法：asset folder add <名称>");
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const view = await request<AssetFolderView>({
    base,
    token,
    method: "POST",
    path: "/asset-folders",
    body: { name },
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, view, `已新建文件夹「${view.name}」（${view.id}）`);
}

/** asset folder rename <名称|id> <新名称> */
export async function assetFolderRename(ctx: Ctx, args: Args): Promise<void> {
  const ref = requireItemID(args, "用法：asset folder rename <名称|id> <新名称>");
  const next = args.positional[1];
  if (typeof next !== "string" || !next.trim()) {
    throw new APIError(-1, "用法：asset folder rename <名称|id> <新名称>", 2);
  }
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const id = await resolveFolderId(ctx, base, token, ref);
  if (!id) throw new APIError(-1, "不能重命名根目录", 2);
  const view = await request<AssetFolderView>({
    base,
    token,
    method: "PATCH",
    path: `/asset-folders/${encodeURIComponent(id)}`,
    body: { name: next.trim() },
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, view, `文件夹已改名为「${view.name}」`);
}

/**
 * asset folder rm <名称|id>
 * 删文件夹会把里面的条目移出库（素材本身不删），属于会造成"东西不见了"的操作，需要确认。
 */
export async function assetFolderRemove(ctx: Ctx, args: Args): Promise<void> {
  const ref = requireItemID(args, "用法：asset folder rm <名称|id>");
  requireInteractive(ctx, "删除文件夹", "或改用网页删除");
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const id = await resolveFolderId(ctx, base, token, ref);
  if (!id) throw new APIError(-1, "不能删除根目录", 2);
  const folders = await loadFolders(ctx, base, token);
  const target = folders.find((f) => f.id === id);
  await askYes(
    ctx,
    `删除文件夹「${target?.name ?? ref}」？其中 ${target?.item_count ?? 0} 个条目会被移出库（素材文件不删）。输入 yes 继续：`,
    "已取消，未删除任何东西",
  );
  const result = await request<{ removed?: number }>({
    base,
    token,
    method: "DELETE",
    path: `/asset-folders/${encodeURIComponent(id)}`,
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, result, `已删除文件夹，移出 ${result.removed ?? 0} 个条目（素材文件仍在）`);
}

/** asset list [--folder root|<名称|id>|all] [--kind] [--q] [--limit] [--cursor] */
export async function assetList(ctx: Ctx, args: Args): Promise<void> {
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const folderRef = typeof args.flags.folder === "string" ? args.flags.folder : "root";
  const query = new URLSearchParams();
  if (folderRef === "all") {
    query.set("folder_id", "all");
  } else {
    const id = await resolveFolderId(ctx, base, token, folderRef);
    query.set("folder_id", id ?? "root");
  }
  for (const key of ["kind", "q", "cursor"]) {
    const value = args.flags[key];
    if (typeof value === "string" && value) query.set(key, value);
  }
  const limit = args.flags.limit;
  query.set("limit", typeof limit === "string" && limit ? limit : "100");

  const page = await request<AssetLibraryItemPage>({
    base,
    token,
    method: "GET",
    path: `/asset-library/items?${query.toString()}`,
    fetchImpl: ctx.fetchImpl,
  });
  const items = page.items ?? [];
  const folders = await loadFolders(ctx, base, token);
  const human = items.length
    ? [
        "条目id\t名称\t文件夹\t类型\t大小",
        ...items.map((item) =>
          [
            item.id,
            item.name || item.asset?.file_name || "（无名）",
            folderNameOf(folders, item.folder_id),
            item.asset?.kind || "?",
            sizeText(item.asset?.byte_size),
          ].join("\t"),
        ),
        page.next_cursor ? `\n还有下一页，用 --cursor ${page.next_cursor} 继续` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "这个位置没有条目";
  emit(ctx, page, human);
}

/** asset move <条目id> <文件夹|root> */
export async function assetMove(ctx: Ctx, args: Args): Promise<void> {
  const itemID = requireItemID(args, "用法：asset move <条目id> <文件夹|root>");
  const to = args.positional[1];
  if (typeof to !== "string" || !to.trim()) {
    throw new APIError(-1, "用法：asset move <条目id> <文件夹|root>", 2);
  }
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const folderId = await resolveFolderId(ctx, base, token, to);
  const view = await request<AssetLibraryItemView>({
    base,
    token,
    method: "PATCH",
    path: `/asset-library/items/${encodeURIComponent(itemID)}`,
    body: { folder_id: folderId },
    fetchImpl: ctx.fetchImpl,
  });
  const folders = await loadFolders(ctx, base, token);
  emit(ctx, view, `已移动到「${folderNameOf(folders, view.folder_id)}」`);
}

/** asset rename <条目id> <新名称> */
export async function assetRename(ctx: Ctx, args: Args): Promise<void> {
  const itemID = requireItemID(args, "用法：asset rename <条目id> <新名称>");
  const next = args.positional[1];
  if (typeof next !== "string" || !next.trim()) {
    throw new APIError(-1, "用法：asset rename <条目id> <新名称>", 2);
  }
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  const result = await request<{ name?: string }>({
    base,
    token,
    method: "PATCH",
    path: `/asset-library/items/${encodeURIComponent(itemID)}/name`,
    body: { name: next.trim() },
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, result, `条目已改名为「${result.name ?? next.trim()}」`);
}

/**
 * asset rm <条目id>：把条目移出资产库，素材文件不删。
 * 这是可逆的（素材还在，能重新加入），但仍会让库里少东西，所以照样要确认。
 */
export async function assetRemove(ctx: Ctx, args: Args): Promise<void> {
  const itemID = requireItemID(args, "用法：asset rm <条目id>");
  requireInteractive(ctx, "移出资产库", "或改用网页操作");
  const base = baseOf(ctx);
  const token = requireToken(ctx);
  await askYes(
    ctx,
    `把条目 ${itemID} 移出资产库？（素材文件不删）输入 yes 继续：`,
    "已取消，未移出任何条目",
  );
  await request<unknown>({
    base,
    token,
    method: "DELETE",
    path: `/asset-library/items/${encodeURIComponent(itemID)}`,
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, { removed: itemID }, `已把条目 ${itemID} 移出资产库（素材文件仍在）`);
}
