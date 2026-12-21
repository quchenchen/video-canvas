import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { hasPty, ok, runCli, runInPty, startSite, tempConfig } from "./helpers/site.ts";

test(
  "个人画布：node duplicate 原子追加副本与入边，复制当前配置并排除产物字段",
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
            position: { x: 100, y: 50 },
            data: {
              kind: "video",
              label: "镜头",
              model: "v1",
              params: {
                duration: 5,
                images: [50],
                prompt: "新提示词",
                src: "/files/x",
                bad: "https://example.com/files/y",
              },
              prompt: "旧剧本请求",
              text: "上次生成正文",
              paramAssets: { "50": { url: "/files/50.png", mediaType: "image" } },
              filedImageRefs: ["source:src", "asset:31", "asset:50", "source:gone", "asset:99"],
              taskId: "88",
              assetId: "99",
              outputs: [{ id: "out" }],
            },
          },
        ],
        edges: [{ id: "incoming", source: "src", target: "video", sourceHandle: "out" }],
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

    const noninteractive = await runCli(["canvas", "node", "duplicate", "c1", "video"], env);
    assert.equal(noninteractive.code, 2, noninteractive.stdout + noninteractive.stderr);
    assert.match(noninteractive.stderr, /需要交互确认/);
    assert.equal(
      site.requests.some(({ method }) => method === "POST" || method === "PUT"),
      false,
    );

    const result = await runInPty(["canvas", "node", "duplicate", "c1", "video"], env, "yes");
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /已保存，版本 4/);
    const post = site.requests.find(({ method }) => method === "POST");
    assert.equal(post?.body.revision, 3);
    const appended = post?.body.nodeAppend;
    const copy = appended?.node;
    assert.deepEqual(copy.position, { x: 716, y: 50 });
    assert.deepEqual(copy.data, {
      kind: "video",
      label: "镜头 副本",
      model: "v1",
      prompt: "新提示词",
      params: { duration: 5, prompt: "新提示词", images: ["50"] },
      paramAssets: { "50": { url: "/files/50.png", mediaType: "image" } },
      filedImageRefs: ["source:src", "asset:31", "asset:50"],
    });
    assert.equal(Object.hasOwn(copy.data, "taskId"), false);
    assert.equal(Object.hasOwn(copy.data, "text"), false);
    assert.equal(Object.hasOwn(copy.data, "assetId"), false);
    assert.equal(Object.hasOwn(copy.data, "outputs"), false);
    assert.equal(Object.hasOwn(copy.data, "manualReferences"), false);
    assert.equal(appended?.edges.length, 1);
    const incoming = appended?.edges[0];
    assert.equal(typeof incoming.id, "string");
    assert.notEqual(incoming.id, "incoming");
    assert.deepEqual(
      { source: incoming.source, target: incoming.target, sourceHandle: incoming.sourceHandle },
      { source: "src", target: copy.id, sourceHandle: "out" },
    );
    assert.equal(
      site.requests.some(({ method }) => method === "PUT"),
      false,
    );
  },
);

test(
  "个人画布：node duplicate 保留文本节点手写正文并取当前提示词",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const canvas = {
      id: "c1",
      title: "个人画布",
      revision: 3,
      payload_json: {
        nodes: [
          {
            id: "script",
            type: "canvas",
            position: { x: 10, y: 10 },
            data: {
              kind: "script",
              label: "剧本",
              text: "手写正文",
              params: { prompt: "新请求" },
            },
          },
        ],
        edges: [],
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

    const result = await runInPty(["canvas", "node", "duplicate", "c1", "script"], env, "yes");
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const post = site.requests.find(({ method }) => method === "POST");
    const copy = post?.body.nodeAppend.node;
    assert.deepEqual(copy.data, {
      kind: "script",
      label: "剧本 副本",
      text: "手写正文",
      prompt: "新请求",
      params: { prompt: "新请求" },
    });
  },
);

test("显式协作版本失效时绝不读取或写入个人画布", async (context) => {
  const site = await startSite(() => ({ status: 404, body: { code: 404, msg: "not found" } }));
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await runCli(
    ["canvas", "node", "duplicate", "c1", "video", "--epoch", "1", "--revision", "3", "--json"],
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
  const args = ["canvas", "node", "duplicate", "c1", "video"];
  args.push("--at", "11,22");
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
  assert.deepEqual(writes[0].body.nodeAppend.node.position, { x: 11, y: 22 });
});

test("英文环境下个人节点操作拒绝脚本写入，错误不夹带中文", async (context) => {
  const site = await startSite(({ path }) => {
    if (path === "/api/v1/me") return ok({ id: 1 });
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await runCli(["canvas", "node", "duplicate", "c1", "v", "--json"], {
    XDG_CONFIG_HOME: root,
    VC_LOCALE: "en-US",
  });
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /interactive confirmation/);
  assert.doesNotMatch(result.stdout, /\p{Script=Han}/u);
  assert.ok(site.requests.every((r) => r.method === "GET"));
});

test("旧服务拒绝快照读取时不打开详情或写入", { skip: !hasPty }, async (context) => {
  const site = await startSite(() => undefined);
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
  const result = await runInPty(["canvas", "node", "duplicate", "c1", "v"], env, "yes");
  assert.notEqual(result.code, 0);
  assert.ok(site.requests.some((r) => r.path === "/api/v1/canvas/c1/snapshot"));
  assert.ok(site.requests.every((r) => r.method === "GET" && r.path !== "/api/v1/canvas/c1"));
  assert.match(result.stdout + result.stderr, /snapshot/i);
});
