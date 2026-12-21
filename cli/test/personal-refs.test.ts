import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { hasPty, ok, runCli, runInPty, startSite, tempConfig } from "./helpers/site.ts";

test(
  "个人画布：node refs 读取参考素材，写入经确认后原子补丁更新 params 与 paramAssets",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const canvas = {
      id: "c1",
      title: "个人画布",
      revision: 3,
      payload_json: {
        nodes: [
          { id: "src", type: "canvas", data: { kind: "image", label: "参考图", assetId: "31" } },
          {
            id: "video",
            type: "canvas",
            data: {
              kind: "video",
              label: "镜头",
              params: { duration: 5, images: [31] },
              paramAssets: {
                "31": { url: "/files/31.png", mediaType: "image" },
                "99": { url: "/files/99.png", mediaType: "image" },
                "88": { url: "/files/88.mp3", mediaType: "audio" },
              },
              filedImageRefs: ["source:src", "asset:31", "asset:77", "asset:99", "source:gone"],
            },
          },
        ],
        edges: [{ id: "e1", source: "src", target: "video" }],
      },
    };
    const site = await startSite(({ method, path, body }) => {
      if (method === "GET" && path === "/api/v1/canvas/c1/collaboration")
        return { status: 404, body: { code: 404, msg: "not found" } };
      if (method === "GET" && path === "/api/v1/canvas/c1/snapshot") return ok(canvas);
      if (method === "GET" && path === "/api/v1/me") return ok({ id: 1 });
      if (method === "POST" && path === "/api/v1/canvas/c1/ops")
        return ok({ revision: 4, changes: [] });
      assert.fail(`意外的请求：${method} ${path} ${JSON.stringify(body)}`);
    });
    context.after(() => site.close());
    const root = tempConfig({ base: site.base, token: "t" });
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const env = { XDG_CONFIG_HOME: root };

    const listed = await runCli(["canvas", "node", "refs", "c1", "video", "--json"], env);
    assert.equal(listed.code, 0, listed.stdout + listed.stderr);
    assert.ok(site.requests.some((r) => r.path === "/api/v1/canvas/c1/snapshot"));
    assert.ok(site.requests.every((r) => r.method === "GET"));
    assert.deepEqual(JSON.parse(listed.stdout).data, {
      revision: "3",
      linked: [{ edgeId: "e1", nodeId: "src", kind: "image", label: "参考图" }],
      manual: { images: [{ assetId: "31" }] },
    });

    const file = path.join(root, "refs.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ images: [{ assetId: "77" }], audios: [{ assetId: "88" }] }),
    );
    const noninteractive = await runCli(
      ["canvas", "node", "refs", "c1", "video", "--input", file],
      env,
    );
    assert.equal(noninteractive.code, 2, noninteractive.stdout + noninteractive.stderr);
    assert.match(noninteractive.stderr, /需要交互确认/);
    assert.equal(
      site.requests.some(({ method }) => method === "POST" || method === "PUT"),
      false,
    );

    const conflict = path.join(root, "refs-conflict.json");
    fs.writeFileSync(
      conflict,
      JSON.stringify({ images: [{ assetId: "77" }], videos: [{ assetId: "31" }] }),
    );
    const rejected = await runInPty(
      ["canvas", "node", "refs", "c1", "video", "--input", conflict],
      env,
      "yes",
    );
    assert.equal(rejected.code, 2, rejected.stdout + rejected.stderr);
    assert.match(
      rejected.stdout + rejected.stderr,
      /素材 31 是 image 类型，不能作为 videos 参考素材/,
    );
    assert.equal(
      site.requests.some(({ method }) => method === "POST" || method === "PUT"),
      false,
    );

    const written = await runInPty(
      ["canvas", "node", "refs", "c1", "video", "--input", file],
      env,
      "yes",
    );
    assert.equal(written.code, 0, written.stdout + written.stderr);
    assert.match(written.stdout, /已保存，版本 4/);
    assert.equal(
      site.requests.some(({ method }) => method === "PUT"),
      false,
    );
    const post = site.requests.find(({ method }) => method === "POST");
    assert.equal(post?.body.revision, 3);
    assert.deepEqual(post?.body.dataPatch, {
      id: "video",
      fields: {
        paramAssets: {
          "99": { url: "/files/99.png", mediaType: "image" },
          "88": { url: "/files/88.mp3", mediaType: "audio" },
        },
        filedImageRefs: ["source:src", "asset:31", "asset:77"],
      },
      delete: ["manualReferences"],
      paramFields: { images: ["77"], audios: ["88"] },
    });
  },
);

test("显式协作版本失效时绝不读取或写入个人画布", async (context) => {
  const site = await startSite(() => ({ status: 404, body: { code: 404, msg: "not found" } }));
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await runCli(
    ["canvas", "node", "refs", "c1", "video", "--epoch", "1", "--revision", "3", "--json"],
    { XDG_CONFIG_HOME: root },
  );
  assert.notEqual(result.code, 0);
  assert.equal(
    site.requests.some((r) => r.path === "/api/v1/canvas/c1/snapshot" || r.method !== "GET"),
    false,
  );
});
test("取消或版本冲突时不重试，也不改用整图写入", { skip: !hasPty }, async (context) => {
  const site = await startSite(({ method, path }) => {
    if (path === "/api/v1/me") return ok({ id: 1 });
    if (path === "/api/v1/canvas/c1/snapshot" && method === "GET")
      return ok({
        id: "c1",
        revision: 7,
        title: "画布",
        payload_json: {
          nodes: [
            {
              id: "video",
              type: "canvas",
              position: { x: 20, y: 30 },
              data: { kind: "video", params: { images: ["12"] } },
            },
          ],
        },
      });
    if (method === "POST" && path === "/api/v1/canvas/c1/ops")
      return { status: 409, body: { code: 30002, msg: "画布版本冲突" } };
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root };
  const args = ["canvas", "node", "refs", "c1", "video"];
  const file = path.join(root, "empty.json");
  fs.writeFileSync(file, "{}");
  args.push("--input", file);
  const cancelled = await runInPty(args, env, "no");
  assert.match(cancelled.stdout + cancelled.stderr, /已取消/);
  assert.equal(
    site.requests.some((r) => r.method !== "GET"),
    false,
  );
  const conflict = await runInPty(args, env, "yes");
  assert.notEqual(conflict.code, 0);
  assert.match(conflict.stdout + conflict.stderr, /版本冲突/);
  const writes = site.requests.filter((r) => r.method !== "GET");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.revision, 7);
  assert.deepEqual(writes[0].body.dataPatch.paramDelete, ["images"]);
});

test("英文环境下个人节点操作拒绝脚本写入，错误不夹带中文", async (context) => {
  const site = await startSite(({ path }) => {
    if (path === "/api/v1/me") return ok({ id: 1 });
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await runCli(["canvas", "node", "refs", "c1", "v", "--input", "-", "--json"], {
    XDG_CONFIG_HOME: root,
    VC_LOCALE: "en-US",
  });
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /interactive confirmation/);
  assert.doesNotMatch(result.stdout, /\p{Script=Han}/u);
  assert.ok(site.requests.every((r) => r.method === "GET"));
});

test("旧服务拒绝快照读取时不打开详情或写入", async (context) => {
  const site = await startSite(() => undefined);
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
  const result = await runCli(["canvas", "node", "refs", "c1", "v", "--json"], env);
  assert.notEqual(result.code, 0);
  assert.ok(site.requests.some((r) => r.path === "/api/v1/canvas/c1/snapshot"));
  assert.ok(site.requests.every((r) => r.method === "GET" && r.path !== "/api/v1/canvas/c1"));
  assert.match(result.stdout + result.stderr, /snapshot/i);
});

test(
  "英文环境下损坏的输入文件会给出英文 JSON 提示，不提交写入",
  { skip: !hasPty },
  async (context) => {
    const site = await startSite(() => undefined);
    context.after(() => site.close());
    const root = tempConfig({ base: site.base, token: "t" });
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "invalid.json");
    fs.writeFileSync(file, "{");
    const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
    const result = await runInPty(
      ["canvas", "node", "refs", "c1", "v", "--input", file],
      env,
      "yes",
    );
    assert.equal(result.code, 2);
    assert.match(result.stdout + result.stderr, /Invalid JSON/);
    assert.ok(site.requests.every((r) => r.method === "GET"));
  },
);
