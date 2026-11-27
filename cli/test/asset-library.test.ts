import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { APIError } from "../src/client.ts";
import {
  assetFolderAdd,
  assetFolderRename,
  assetFolders,
  assetList,
  assetMove,
  assetRemove,
  assetRename,
  assetSync,
  assetUpload,
} from "../src/commands/index.ts";
import type { Ctx } from "../src/types.ts";
import { ok, startSite, type Json, type Recorded } from "./helpers/site.ts";

// 资产库命令族：断言「CLI 实际发了什么请求」，不看代码看起来对不对。
// 重点覆盖三件事：文件夹按名称解析、上传后归位、目录同步的幂等与不删除。

function ctxFor(base: string, lines: string[] = [], errors: string[] = []): Ctx {
  return {
    env: {},
    creds: null,
    credsPath: "/tmp/never",
    base: `${base}/api/v1`,
    baseError: null,
    baseMismatch: null,
    token: "test-token",
    json: true,
    stdout: (line) => lines.push(line),
    stderr: (line) => errors.push(line),
    fetchImpl: fetch,
  };
}

function payloadOf(line: string | undefined): Json {
  return JSON.parse(line || "{}").data as Json;
}

/** 从 multipart 原文里取文件名与文件真实字节数（素材视图要靠它对账）。 */
function multipartOf(raw: string): { fileName: string; size: number } {
  const fileMatch = /filename="([^"]+)"/.exec(raw);
  const headerEnd = raw.indexOf("\r\n\r\n");
  const boundary = /^--([^\r\n]+)/.exec(raw)?.[1] || "";
  let size = 0;
  if (headerEnd >= 0 && boundary) {
    const end = raw.indexOf(`\r\n--${boundary}`, headerEnd + 4);
    size = end > 0 ? Buffer.byteLength(raw.slice(headerEnd + 4, end), "latin1") : 0;
  }
  return { fileName: fileMatch ? fileMatch[1]! : "unknown.png", size };
}

const FOLDERS = { items: [{ id: "f1", name: "角色", item_count: 2 }] };

test("asset folders：列文件夹与条目数", async () => {
  const site = await startSite((req) => {
    if (req.method === "GET" && req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetFolders(ctxFor(site.base, lines));
  } finally {
    await site.close();
  }
  assert.equal(site.requests.length, 1);
  assert.equal(site.requests[0]!.headers.authorization, "Bearer test-token");
  assert.deepEqual(payloadOf(lines[0]).items, FOLDERS.items);
});

test("asset folder add：POST 名称，201 也算成功", async () => {
  const site = await startSite((req) => {
    if (req.method === "POST" && req.path === "/api/v1/asset-folders") {
      return { status: 201, body: { code: 0, data: { id: "f9", name: req.body.name } } };
    }
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetFolderAdd(ctxFor(site.base, lines), { positional: ["场景"], flags: {} });
  } finally {
    await site.close();
  }
  assert.deepEqual(site.requests[0]!.body, { name: "场景" });
  assert.equal(payloadOf(lines[0]).id, "f9");
});

test("asset folder rename：按名称解析成 id 再改名", async () => {
  const site = await startSite((req) => {
    if (req.method === "GET" && req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    if (req.method === "PATCH" && req.path === "/api/v1/asset-folders/f1") {
      return ok({ id: "f1", name: req.body.name });
    }
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetFolderRename(ctxFor(site.base, lines), {
      positional: ["角色", "人物"],
      flags: {},
    });
  } finally {
    await site.close();
  }
  const patch = site.requests.find((r) => r.method === "PATCH")!;
  assert.equal(patch.path, "/api/v1/asset-folders/f1", "名称必须被解析成 id");
  assert.deepEqual(patch.body, { name: "人物" });
});

test("asset list：默认看根目录，limit 缺省 100", async () => {
  const site = await startSite((req) => {
    if (req.path === "/api/v1/asset-library/items") {
      return ok({ items: [], next_cursor: "" });
    }
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetList(ctxFor(site.base, lines), { positional: [], flags: {} });
  } finally {
    await site.close();
  }
  const list = site.requests.find((r) => r.path === "/api/v1/asset-library/items")!;
  assert.equal(list.query.get("folder_id"), "root");
  assert.equal(list.query.get("limit"), "100");
});

test("asset list --folder 角色：把名称解析成文件夹 id", async () => {
  const site = await startSite((req) => {
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    if (req.path === "/api/v1/asset-library/items") return ok({ items: [], next_cursor: "" });
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetList(ctxFor(site.base, lines), { positional: [], flags: { folder: "角色" } });
  } finally {
    await site.close();
  }
  const list = site.requests.find((r) => r.path === "/api/v1/asset-library/items")!;
  assert.equal(list.query.get("folder_id"), "f1");
});

test("asset list --folder all：不做名称解析，直接查全部", async () => {
  const site = await startSite((req) => {
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    if (req.path === "/api/v1/asset-library/items") return ok({ items: [], next_cursor: "" });
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetList(ctxFor(site.base, lines), { positional: [], flags: { folder: "all" } });
  } finally {
    await site.close();
  }
  const list = site.requests.find((r) => r.path === "/api/v1/asset-library/items")!;
  assert.equal(list.query.get("folder_id"), "all");
});

test("asset list：文件夹名不存在时报用法错误并列出已有名称", async () => {
  const site = await startSite((req) => {
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    return undefined;
  });
  try {
    await assert.rejects(
      () => assetList(ctxFor(site.base), { positional: [], flags: { folder: "道具" } }),
      (err: unknown) => {
        assert.ok(err instanceof APIError);
        assert.equal(err.status, 2);
        assert.match(err.message, /角色/);
        return true;
      },
    );
  } finally {
    await site.close();
  }
  assert.ok(
    !site.requests.some((r) => r.path === "/api/v1/asset-library/items"),
    "解析失败就不该去查条目",
  );
});

test("asset move：把条目挪到指定文件夹", async () => {
  const site = await startSite((req) => {
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    if (req.method === "PATCH" && req.path === "/api/v1/asset-library/items/i7") {
      return ok({ id: "i7", folder_id: "f1" });
    }
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetMove(ctxFor(site.base, lines), { positional: ["i7", "角色"], flags: {} });
  } finally {
    await site.close();
  }
  const patch = site.requests.find((r) => r.method === "PATCH")!;
  assert.deepEqual(patch.body, { folder_id: "f1" });
});

test("asset rename：改库内显示名，走 /name 子路径", async () => {
  const site = await startSite((req) => {
    if (req.method === "PATCH" && req.path === "/api/v1/asset-library/items/i7/name") {
      return ok({ name: req.body.name });
    }
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetRename(ctxFor(site.base, lines), {
      positional: ["i7", "林川·常服"],
      flags: {},
    });
  } finally {
    await site.close();
  }
  assert.deepEqual(site.requests[0]!.body, { name: "林川·常服" });
});

test("asset rm：非交互终端直接拒绝，一个请求都不发", async () => {
  const site = await startSite(() => ok({}));
  try {
    await assert.rejects(
      () => assetRemove(ctxFor(site.base), { positional: ["i7"], flags: {} }),
      (err: unknown) => {
        assert.ok(err instanceof APIError);
        assert.equal(err.status, 2);
        assert.match(err.message, /确认/);
        return true;
      },
    );
  } finally {
    await site.close();
  }
  assert.equal(site.requests.length, 0);
});

test("asset upload --folder：上传后加入资产库并归位，输出带 library", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-lib-"));
  const file = path.join(dir, "林川·常服.png");
  fs.writeFileSync(file, Buffer.from("fake-png-bytes"));
  let uploaded: { fileName: string; size: number } | null = null;
  const site = await startSite((req) => {
    if (req.path === "/api/v1/assets/upload-intents") return ok({ mode: "proxy" });
    if (req.method === "POST" && req.path === "/api/v1/assets") {
      uploaded = multipartOf(req.raw);
      return ok({ id: 555, kind: "image", ...uploaded });
    }
    if (req.path === "/api/v1/asset-folders") return ok(FOLDERS);
    if (req.method === "POST" && req.path === "/api/v1/asset-library/items") {
      return {
        status: 201,
        body: { code: 0, data: { id: "i9", name: req.body.name, folder_id: req.body.folder_id } },
      };
    }
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetUpload(ctxFor(site.base, lines), {
      positional: [file],
      flags: { folder: "角色", name: "林川·常服" },
    });
  } finally {
    await site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const add = site.requests.find((r) => r.path === "/api/v1/asset-library/items")!;
  assert.deepEqual(add.body, { asset_id: 555, folder_id: "f1", name: "林川·常服" });
  const data = payloadOf(lines[0]);
  assert.equal(data.id, 555);
  assert.deepEqual(data.library, { id: "i9", name: "林川·常服", folder_id: "f1" });
  assert.equal(uploaded!.fileName, "林川·常服.png");
});

test("asset upload：不带 --folder/--name 时保持纯上传，不进库", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-lib-"));
  const file = path.join(dir, "ref.png");
  fs.writeFileSync(file, Buffer.from("x"));
  const site = await startSite((req) => {
    if (req.path === "/api/v1/assets/upload-intents") return ok({ mode: "proxy" });
    if (req.path === "/api/v1/assets") return ok({ id: 7, kind: "image" });
    return undefined;
  });
  const lines: string[] = [];
  try {
    await assetUpload(ctxFor(site.base, lines), { positional: [file], flags: {} });
  } finally {
    await site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(
    !site.requests.some((r) => r.path === "/api/v1/asset-library/items"),
    "纯上传场景不该往库里塞东西",
  );
  assert.equal(payloadOf(lines[0]).library, undefined);
});

/** 同步用例的假站点：有状态的文件夹 / 条目 / 上传计数。 */
function syncSite(seed: { folders?: unknown[]; items?: Json[] } = {}) {
  const folders = (seed.folders ?? []) as Json[];
  const items = seed.items ?? [];
  let seq = 100;
  const assets = new Map<number, Json>();
  return startSite((req: Recorded) => {
    if (req.path === "/api/v1/asset-folders" && req.method === "GET") {
      return ok({
        items: folders.map((f) => ({
          ...f,
          item_count: items.filter((i) => i.folder_id === f.id).length,
        })),
      });
    }
    if (req.path === "/api/v1/asset-folders" && req.method === "POST") {
      const folder = { id: `f${++seq}`, name: req.body.name };
      folders.push(folder);
      return { status: 201, body: { code: 0, data: folder } };
    }
    if (req.path === "/api/v1/assets/upload-intents") return ok({ mode: "proxy" });
    if (req.path === "/api/v1/assets" && req.method === "POST") {
      const { fileName, size } = multipartOf(req.raw);
      const asset = { id: ++seq, kind: "image", file_name: fileName, byte_size: size };
      assets.set(asset.id, asset);
      return ok(asset);
    }
    if (req.path === "/api/v1/asset-library/items" && req.method === "GET") {
      return ok({ items, next_cursor: "" });
    }
    if (req.path === "/api/v1/asset-library/items" && req.method === "POST") {
      const asset = assets.get(Number(req.body.asset_id)) || {};
      const item = {
        id: `i${++seq}`,
        name: req.body.name,
        folder_id: req.body.folder_id ?? null,
        asset,
      };
      items.push(item);
      return { status: 201, body: { code: 0, data: item } };
    }
    const move = /^\/api\/v1\/asset-library\/items\/([^/]+)$/.exec(req.path);
    if (move && req.method === "PATCH") {
      const item = items.find((i) => i.id === move[1]);
      if (item) item.folder_id = req.body.folder_id ?? null;
      return ok(item);
    }
    const rename = /^\/api\/v1\/asset-library\/items\/([^/]+)\/name$/.exec(req.path);
    if (rename && req.method === "PATCH") {
      const item = items.find((i) => i.id === rename[1]);
      if (item) item.name = req.body.name;
      return ok({ name: req.body.name });
    }
    return undefined;
  });
}

function tempTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vc-sync-"));
  fs.mkdirSync(path.join(root, "角色"));
  fs.mkdirSync(path.join(root, "场景"));
  fs.writeFileSync(path.join(root, "角色", "林川·常服.png"), Buffer.from("aaa"));
  fs.writeFileSync(path.join(root, "场景", "升压站·夜.png"), Buffer.from("bbbb"));
  return root;
}

test("asset sync：默认 dry-run 只出计划，不写任何东西", async () => {
  const root = tempTree();
  const site = await syncSite();
  const lines: string[] = [];
  try {
    await assetSync(ctxFor(site.base, lines), { positional: [root], flags: {} });
  } finally {
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  const writes = site.requests.filter((r) => r.method !== "GET");
  assert.equal(writes.length, 0, "dry-run 不能有任何写请求");
});

test("asset sync --check：有差异时退出码 1，无差异时 0", async () => {
  const root = tempTree();
  const site = await syncSite();
  try {
    const before = process.exitCode;
    await assetSync(ctxFor(site.base), { positional: [root], flags: { check: true } });
    assert.equal(process.exitCode, 1, "有漂移必须给非零退出码");
    process.exitCode = before;
  } finally {
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset sync --apply：建文件夹、上传归位；重跑零写入", async () => {
  const root = tempTree();
  const site = await syncSite();
  try {
    await assetSync(ctxFor(site.base), { positional: [root], flags: { apply: true } });
    const countOf = (method: string, p: string) =>
      site.requests.filter((r) => r.method === method && r.path === p).length;
    assert.equal(countOf("POST", "/api/v1/asset-folders"), 2, "两个子目录各建一个文件夹");
    assert.equal(countOf("POST", "/api/v1/assets"), 2, "两个文件各上传一次");
    assert.equal(countOf("POST", "/api/v1/asset-library/items"), 2, "上传后各入库一次");

    const secondRunStart = site.requests.length;
    await assetSync(ctxFor(site.base), { positional: [root], flags: { apply: true } });
    const writes = site.requests
      .slice(secondRunStart)
      .filter((r) => r.method === "POST" || r.method === "PATCH" || r.method === "DELETE");
    assert.equal(writes.length, 0, "第二次必须零写入（幂等）");
  } finally {
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset sync：本地删掉文件后只报告，不产生删除请求", async () => {
  const root = tempTree();
  const site = await syncSite();
  const lines: string[] = [];
  try {
    await assetSync(ctxFor(site.base, lines), { positional: [root], flags: { apply: true } });
    fs.rmSync(path.join(root, "场景", "升压站·夜.png"));
    lines.length = 0;
    await assetSync(ctxFor(site.base, lines), { positional: [root], flags: { apply: true } });
  } finally {
    await site.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.ok(!site.requests.some((r) => r.method === "DELETE"), "同步永远不删东西");
  const data = payloadOf(lines[0]);
  assert.equal(data.plan.missingLocal.length, 1, "本地没有的要列进报告");
});
