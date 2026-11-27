#!/usr/bin/env node
/**
 * 第一期：本地资产目录 → 个人资产库（文件夹 + 上传 + 命名 + 对账）。
 *
 * 只做「仓库」这一侧：把团队在外部梳理好的角色图、场景图、道具图按目录结构灌进素材库，
 * 并且能反复执行而不产生重复条目。**不碰画布、不碰剧本、不触发生成。**
 *
 * 为什么不用浏览器：BrowserSkill 只有点击/输入/滚动，没有设置 file input 的能力，
 * 批量选文件必然弹系统原生对话框，自动化点不到。上传这条腿只能走 HTTP。
 * 画布里的「上架」（把素材库的图挂到角色卡）才用浏览器，走真实 UI 才不会漏字段。
 *
 * 用法：
 *   node scripts/asset-sync/sync.mjs --dir <本地资产目录>              # 只出计划（dry-run）
 *   node scripts/asset-sync/sync.mjs --dir <目录> --apply              # 执行
 *   node scripts/asset-sync/sync.mjs --dir <目录> --check              # 有漂移就退出码 1
 *   node scripts/asset-sync/sync.mjs --dir <目录> --only 角色           # 只处理某个文件夹
 *
 * 目录约定：一级子目录 = 素材库文件夹名，文件名（去扩展名）= 库内名称。
 *   assets/
 *     角色/林川·常服.png          → 文件夹「角色」/ 名称「林川·常服」
 *     角色/林川·雨夜.png
 *     场景/升压站·夜.png          → 文件夹「场景」
 *     loose.png                  → 根目录，名称「loose」
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
};

/** 单文件超过这个大小就提示：脚本会把整个文件读进内存，视频素材应该走直传。 */
const IN_MEMORY_LIMIT = 64 * 1024 * 1024;

/** 每用户最多 100 个文件夹（服务端限制），本地超了要提前说。 */
const MAX_FOLDERS = 100;

/** 生产主机：写操作必须有 --allow-production，避免顺手把测试素材灌进线上库。 */
const PRODUCTION_HOSTS = new Set(["ai.zuojias.com.cn"]);

function assertWritableTarget(base, flags) {
  let host = "";
  try {
    host = new URL(base).hostname;
  } catch {
    throw new Error(`API 地址不合法：${base}`);
  }
  if (PRODUCTION_HOSTS.has(host) && !flags.allowProduction) {
    throw new Error(`${host} 是生产环境，拒绝写入。按约定先在测试环境验证；确实要写生产再加 --allow-production`);
  }
}

function parseArgs(argv) {
  const flags = { apply: false, check: false, json: false, dir: "", only: "", base: "", allowProduction: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") flags.apply = true;
    else if (arg === "--check") flags.check = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--dir") flags.dir = argv[++i] || "";
    else if (arg === "--only") flags.only = argv[++i] || "";
    else if (arg === "--base") flags.base = argv[++i] || "";
    else if (arg === "--allow-production") flags.allowProduction = true;
    else if (arg === "-h" || arg === "--help") flags.help = true;
    else if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
    else if (!flags.dir) flags.dir = arg;
  }
  return flags;
}

/** 凭据与 CLI 共用一份，避免两套登录态。 */
function loadCredentials() {
  const base = process.env.VC_CONFIG_HOME || path.join(os.homedir(), ".config");
  const file = path.join(base, "video-canvas", "credentials.json");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`读不到凭据 ${file}，先跑一次 vc login`);
  }
  if (!raw.token) throw new Error(`凭据里没有 token：${file}`);
  return { base: raw.base, token: raw.token, expireAt: raw.expire_at };
}

async function call(creds, method, apiPath, body) {
  const url = `${creds.base.replace(/\/+$/, "")}${apiPath}`;
  const headers = { Authorization: `Bearer ${creds.token}` };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${method} ${apiPath} 返回非 JSON（${res.status}）：${text.slice(0, 200)}`);
  }
  if (!res.ok || parsed.code !== 0) {
    throw new Error(`${method} ${apiPath} 失败（${res.status} / code ${parsed.code}）：${parsed.msg}`);
  }
  return parsed.data;
}

/** 流式上传会绕开内存占用，但这里为了少一条代码路径用 multipart 内存缓冲；大文件先提示。 */
async function uploadAsset(creds, absPath, fileName, size) {
  if (size > IN_MEMORY_LIMIT) {
    throw new Error(`${fileName} 超过 ${IN_MEMORY_LIMIT / 1024 / 1024}MB，本脚本不适合传这么大的文件`);
  }
  const mime = MIME_BY_EXT[path.extname(fileName).toLowerCase()] || "application/octet-stream";
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(absPath)], { type: mime }), fileName);
  const url = `${creds.base.replace(/\/+$/, "")}/assets`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${creds.token}` },
    body: form,
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`上传 ${fileName} 返回非 JSON（${res.status}）：${text.slice(0, 200)}`);
  }
  if (!res.ok || parsed.code !== 0) {
    throw new Error(`上传 ${fileName} 失败（${res.status} / code ${parsed.code}）：${parsed.msg}`);
  }
  return parsed.data;
}

function sha256Of(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** 一级子目录即文件夹；根目录文件 folder 为 null。 */
function scanLocal(dir, only) {
  const files = [];
  const folders = new Set();
  const walk = (abs, folder) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".")) continue;
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        if (!folder) {
          if (only && entry.name !== only) continue;
          folders.add(entry.name);
          walk(child, entry.name);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      if (!MIME_BY_EXT[path.extname(entry.name).toLowerCase()]) continue;
      if (only && folder !== only) continue;
      const stat = fs.statSync(child);
      files.push({
        abs: child,
        rel: path.relative(dir, child),
        folder,
        fileName: entry.name,
        name: path.basename(entry.name, path.extname(entry.name)),
        size: stat.size,
        sha256: sha256Of(child),
      });
    }
  };
  walk(dir, null);
  return { files, folders: [...folders].sort() };
}

async function fetchAllItems(creds) {
  const items = [];
  let cursor = "";
  for (;;) {
    const query = new URLSearchParams({ folder_id: "all", limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const page = await call(creds, "GET", `/asset-library/items?${query}`);
    items.push(...(page.items || []));
    cursor = page.next_cursor || "";
    if (!cursor) break;
  }
  return items;
}

/** 远端没有 sha256，只能用「原始文件名 + 字节数」认同一份文件。 */
function remoteKey(fileName, size) {
  return `${fileName}\u0000${size}`;
}

function buildPlan({ files, folders }, remoteItems, remoteFolders) {
  const folderByName = new Map(remoteFolders.map((f) => [f.name, f]));
  const itemByKey = new Map();
  for (const item of remoteItems) {
    const asset = item.asset || {};
    const key = remoteKey(asset.file_name || "", asset.byte_size ?? -1);
    // 同一份素材可能被加了两次库，保留第一条，其余在报告里点出来
    if (!itemByKey.has(key)) itemByKey.set(key, item);
  }

  const plan = { createFolders: [], uploads: [], moves: [], renames: [], notes: [], missingLocal: [] };
  const seenFolders = new Set();

  for (const name of folders) {
    if (folderByName.has(name)) continue;
    if (!seenFolders.has(name)) {
      plan.createFolders.push(name);
      seenFolders.add(name);
    }
  }

  const localKeys = new Set();
  for (const file of files) {
    const key = remoteKey(file.fileName, file.size);
    localKeys.add(key);
    const existing = itemByKey.get(key);
    if (!existing) {
      plan.uploads.push(file);
      continue;
    }
    const targetFolderId = file.folder ? (folderByName.get(file.folder)?.id ?? null) : null;
    const currentFolderId = existing.folder_id ?? null;
    if (file.folder && !folderByName.has(file.folder)) {
      // 这次会新建，apply 阶段再回填 id，先记意图
      plan.moves.push({ item: existing, file, toFolderName: file.folder, toFolderId: null });
    } else if ((targetFolderId ?? null) !== (currentFolderId ?? null)) {
      plan.moves.push({ item: existing, file, toFolderName: file.folder, toFolderId: targetFolderId });
    }
    const currentName = (existing.name || "").trim();
    if (currentName !== file.name) {
      plan.renames.push({ item: existing, file, to: file.name });
    }
  }

  for (const item of remoteItems) {
    const asset = item.asset || {};
    const key = remoteKey(asset.file_name || "", asset.byte_size ?? -1);
    if (!localKeys.has(key)) {
      const folderName = remoteFolders.find((f) => f.id === item.folder_id)?.name || "（根目录）";
      plan.missingLocal.push(`${folderName}/${item.name || asset.file_name || "?"}`);
    }
  }

  if (remoteFolders.length + plan.createFolders.length > MAX_FOLDERS) {
    plan.notes.push(`文件夹将达 ${remoteFolders.length + plan.createFolders.length} 个，超过服务端上限 ${MAX_FOLDERS}`);
  }
  return plan;
}

function printPlan(plan, files, flags, drift) {
  const lines = [];
  lines.push(`本地 ${files.length} 个文件 → 计划：新建文件夹 ${plan.createFolders.length}、上传 ${plan.uploads.length}、移动 ${plan.moves.length}、改名 ${plan.renames.length}`);
  if (plan.createFolders.length) {
    lines.push("\n新建文件夹：");
    for (const name of plan.createFolders) lines.push(`  + ${name}`);
  }
  if (plan.uploads.length) {
    lines.push("\n上传：");
    for (const file of plan.uploads) {
      lines.push(`  ${file.folder ? `${file.folder}/` : ""}${file.fileName} → 「${file.name}」（${(file.size / 1024).toFixed(0)}KB）`);
    }
  }
  if (plan.moves.length) {
    lines.push("\n移动归类：");
    for (const move of plan.moves) lines.push(`  ${move.file.fileName} → 文件夹「${move.toFolderName || "根目录"}」`);
  }
  if (plan.renames.length) {
    lines.push("\n规范命名：");
    for (const rename of plan.renames) {
      lines.push(`  ${rename.item.name || rename.item.asset?.file_name} → 「${rename.to}」`);
    }
  }
  if (plan.missingLocal.length) {
    lines.push(`\n库里多出来（本地没有，不动它，只列出来）：${plan.missingLocal.length} 条`);
    for (const item of plan.missingLocal.slice(0, 20)) lines.push(`  · ${item}`);
    if (plan.missingLocal.length > 20) lines.push(`  … 另有 ${plan.missingLocal.length - 20} 条`);
  }
  if (plan.notes.length) {
    lines.push("\n注意：");
    for (const note of plan.notes) lines.push(`  ! ${note}`);
  }
  if (drift > 0 && !flags.apply && !flags.check) lines.push("\n这是 dry-run。确认无误后加 --apply 写入。");
  console.log(lines.join("\n"));
}

async function applyPlan(creds, plan, remoteFolders) {
  const folderByName = new Map(remoteFolders.map((f) => [f.name, f]));
  let writes = 0;

  for (const name of plan.createFolders) {
    const created = await call(creds, "POST", "/asset-folders", { name });
    folderByName.set(name, created);
    writes += 1;
    console.log(`  建文件夹「${name}」→ ${created.id}`);
  }

  for (const file of plan.uploads) {
    const asset = await uploadAsset(creds, file.abs, file.fileName, file.size);
    const folderId = file.folder ? (folderByName.get(file.folder)?.id ?? null) : null;
    await call(creds, "POST", "/asset-library/items", {
      asset_id: Number(asset.id),
      folder_id: folderId,
      name: file.name,
    });
    writes += 1;
    console.log(`  上传 ${file.rel} → 素材 ${asset.id}`);
  }

  for (const move of plan.moves) {
    const folderId = move.toFolderId ?? (move.toFolderName ? (folderByName.get(move.toFolderName)?.id ?? null) : null);
    await call(creds, "PATCH", `/asset-library/items/${move.item.id}`, { folder_id: folderId });
    writes += 1;
    console.log(`  归类 ${move.file.fileName} → 「${move.toFolderName || "根目录"}」`);
  }

  for (const rename of plan.renames) {
    await call(creds, "PATCH", `/asset-library/items/${rename.item.id}/name`, { name: rename.to });
    writes += 1;
    console.log(`  改名 → 「${rename.to}」`);
  }

  return writes;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help || !flags.dir) {
    console.log(
      "用法：node scripts/asset-sync/sync.mjs --dir <本地资产目录> [--apply|--check] [--only 文件夹] [--base URL] [--allow-production]",
    );
    return flags.help ? 0 : 2;
  }
  const dir = path.resolve(flags.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`目录不存在：${dir}`);

  const creds = loadCredentials();
  if (flags.base) creds.base = flags.base;

  const local = scanLocal(dir, flags.only);
  if (!local.files.length) throw new Error(`目录里没有可上传的图片/视频/音频：${dir}`);

  const [folderList, remoteItems] = await Promise.all([
    call(creds, "GET", "/asset-folders"),
    fetchAllItems(creds),
  ]);
  const remoteFolders = folderList.items || [];

  const plan = buildPlan(local, remoteItems, remoteFolders);
  const drift = plan.createFolders.length + plan.uploads.length + plan.moves.length + plan.renames.length;

  if (flags.json) {
    console.log(JSON.stringify({ ok: true, data: { drift, plan: { ...plan, uploads: plan.uploads.map((f) => f.rel) } } }));
  } else {
    printPlan(plan, local.files, flags, drift);
  }

  if (flags.check) return drift ? 1 : 0;
  if (!flags.apply || drift === 0) {
    if (!flags.apply && drift > 0) return 0;
    if (drift === 0 && !flags.json) console.log("\n本地与素材库已对齐，无需写入。");
    return 0;
  }

  assertWritableTarget(creds.base, flags);
  console.log("\n执行：");
  const writes = await applyPlan(creds, plan, remoteFolders);
  console.log(`\n完成，共 ${writes} 次写入。重跑一次可验证幂等（应显示无需写入）。`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(`失败：${err.message}`);
    process.exitCode = 1;
  },
);
