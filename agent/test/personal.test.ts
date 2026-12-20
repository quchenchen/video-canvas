import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeRunContext, encodeRunContext } from "../src/platform-client.ts";
import { openStore } from "../src/store/store.ts";
import { DuplicateError } from "../src/store/errors.ts";
import { codec } from "./engine-helpers.ts";
import { withHttp } from "./http-helpers.ts";
import { DECLS } from "./fake-go.ts";

const personal = "/agent/personal/sessions";
const canvas = "/canvas/" + codec.encode(7n) + "/agent/sessions";
const role = { "x-agent-role": "admin" };
const other = { "x-agent-user": "2" };
const run = (session: string) => "/agent/sessions/" + session + "/runs";

test("独立对话无画布，同账号下与后台会话列表互不影响，越权及跨作用域切换被拒绝", () =>
  withHttp({ turns: [] }, async (h, e) => {
    const created = await h.call("POST", personal, { mode: "personal", title: "选角" });
    assert.equal(created.status, 200);
    const sid = created.body.data.id;
    assert.equal(created.body.data.canvas_id, "0");
    assert.equal(created.body.data.mode, "personal");
    assert.equal(created.body.data.model_key, "claude");
    assert.equal((await h.call("POST", personal, { mode: "admin" })).status, 400);
    const invalidMode = await h.call("POST", personal, { mode: "all" });
    assert.equal(invalidMode.status, 400);
    assert.match(invalidMode.body.msg, /独立对话不支持指定其他模式/);
    assert.equal((await h.call("POST", personal, { model_key: "bad" })).body.code, 60002);
    const admin = (await h.call("POST", "/admin/sessions", {}, role)).body.data.id;
    assert.deepEqual(
      (await h.call("GET", personal)).body.data.map((s: { id: string }) => s.id),
      [sid],
    );
    assert.deepEqual(
      (await h.call("GET", "/admin/sessions", undefined, role)).body.data.map(
        (s: { id: string }) => s.id,
      ),
      [admin],
    );
    assert.deepEqual((await h.call("GET", personal, undefined, other)).body.data, []);
    assert.equal(
      (await h.call("GET", "/agent/sessions/" + sid + "/history", undefined, other)).status,
      404,
    );
    assert.equal((await h.call("POST", run(sid), { message: "测试" }, other)).status, 404);
    for (const fields of [
      { mode: "admin" },
      { mode: "script" },
      { mode: "all" },
      { selection: ["x"] },
      { collaboration_epoch: 7 },
    ]) {
      assert.equal(
        (await h.call("POST", run(sid), { message: "测试", ...fields }, role)).status,
        400,
      );
    }
    assert.equal(
      (await h.call("POST", run(admin), { message: "测试", mode: "personal" }, role)).status,
      400,
    );
    assert.equal((await h.call("POST", canvas, { mode: "personal" })).status, 400);
    assert.equal(
      (
        await h.call("POST", run(codec.encodeDecimal(e.sessionId)), {
          message: "测试",
          mode: "personal",
        })
      ).status,
      400,
    );
    assert.ok(
      !e.go.paths().some((x) => x.endsWith("canvases/check") || x.endsWith("runs/prepare")),
    );
  }));

test("独立对话复用消息、附件及使用量校验，对模型屏蔽画布、后台和脚本工具", () =>
  withHttp(
    {
      turns: [{ text: "已整理选角表" }],
      setup: {
        tools: [
          ...DECLS.map((t) => ({ ...t, scriptable: true })),
          { ...DECLS[0], name: "admin_query" },
          { ...DECLS[0], name: "skill_read", scriptable: true },
          { ...DECLS[0], name: "web_fetch" },
        ],
        disabled_tools: ["show_card"],
      },
      checkMessage: (body) =>
        body.message.includes("(node:")
          ? { error: { code: 10001, status: 400, msg: "独立对话不能引用画布节点" } }
          : { selection: [] },
    },
    async (h, e) => {
      const sid = (await h.call("POST", personal, {})).body.data.id;
      assert.equal((await h.call("POST", run(sid), { message: "@[剧本](node:abc)" })).status, 400);
      const m = await h.call("POST", run(sid), {
        message: "给我一个角色设定",
        mode: "personal",
        attachments: [{ asset_id: "24" }],
      });
      assert.equal(m.status, 202);
      await e.engine.idle();
      const r = e.store.getRun("1", codec.decodeDecimal(m.body.data.id)!);
      assert.equal(r.status, "succeeded");
      assert.equal(r.spentCredits, 1);
      const req = e.go.modelRequests[0];
      const rc = decodeRunContext(String(req.headers["x-agent-context"]));
      assert.equal(rc.canvas_id, "0");
      assert.equal(rc.mode, "personal");
      assert.deepEqual(e.go.seen.find((s) => s.path.endsWith("/messages/check"))!.body, {
        user_id: "1",
        canvas_id: "0",
        mode: "personal",
        selection: [],
        message: "@[剧本](node:abc)",
      });
      assert.ok(e.go.paths().includes("POST /attachments/check"));
      assert.deepEqual(
        req.body.tools.map((t: { function: { name: string } }) => t.function.name).sort(),
        ["ask_user", "model_list", "plan_update", "skill_read"],
      );
      assert.equal((await h.call("POST", "/agent/runs/" + m.body.data.id + "/undo")).status, 400);
      assert.ok(!e.go.paths().includes("POST /canvases/check"));
    },
  ));

test("独立对话和后台运行各自按用户互斥，同账号可并行，不能给独立对话指定非零画布", () => {
  const rc = { run_id: "1", user_id: "1", session_id: "1", mode: "personal", canvas_id: "0" };
  assert.doesNotThrow(() => encodeRunContext(rc));
  assert.throws(() => encodeRunContext({ ...rc, canvas_id: "7" }));
  const store = openStore(":memory:", { workerId: 1 });
  try {
    const make = (mode: string, userId = "1") => {
      const sess = store.createSession({
        title: "",
        mode,
        userId,
        canvasId: "0",
        modelKey: "claude",
      });
      return store.createRun({
        sessionId: sess.id,
        mode,
        userId,
        canvasId: "0",
        status: "running",
      });
    };
    const admin = make("admin");
    const solo = make("personal");
    make("personal", "2");
    assert.throws(() => make("personal"), DuplicateError);
    assert.throws(() => make("admin"), DuplicateError);
    assert.equal(store.activeRun("0", "1", "personal")?.id, solo.id);
    assert.equal(store.activeRun("0", "1", "admin")?.id, admin.id);
  } finally {
    store.close();
  }
});

test("独立对话提问时仅原用户可回答，跨会话互斥提示清楚，续跑按版本恢复技能", () =>
  withHttp(
    {
      turns: [
        { tools: [{ id: "ask", name: "ask_user", args: { question: "什么年代？" } }] },
        { text: "已补充" },
      ],
      setup: { skill_versions: { casting: "9007199254740995" } },
      skillContext: (message) => (message.includes("(skill:casting)") ? "定妆技能正文标记" : ""),
    },
    async (h, e) => {
      const sid = (await h.call("POST", personal, {})).body.data.id;
      const second = (await h.call("POST", personal, {})).body.data.id;
      const created = await h.call("POST", run(sid), {
        message: "@[定妆](skill:casting) 根据剧本选角",
        skill_versions: { casting: "99" },
      });
      assert.equal(created.status, 202);
      await e.engine.idle();
      const rid = codec.decodeDecimal(created.body.data.id)!;
      assert.equal(e.store.getRun("1", rid).status, "waiting_input");
      const denied = await h.call("POST", run(second), { message: "新的问题" });
      assert.equal(denied.body.code, 60001);
      assert.match(denied.body.msg, /小镜的独立对话/);
      assert.doesNotMatch(denied.body.msg, /画布/);
      const approval = e.store.listApprovals(rid)[0];
      const decision = "/agent/approvals/" + codec.encodeDecimal(approval.id) + "/decision";
      const answer = { decision: "approve", answer: "明朝" };
      assert.equal((await h.call("POST", decision, answer, other)).status, 404);
      assert.equal((await h.call("POST", decision, answer)).status, 200);
      await e.engine.idle();
      assert.equal(e.store.getRun("1", rid).status, "succeeded");
      const reload = e.go.seen.find(
        (s) => s.path.endsWith("/runs/prepare") && s.body.interjection,
      )!;
      assert.deepEqual(reload.body.skill_versions, { casting: "9007199254740995" });
      assert.equal(decodeRunContext(String(reload.headers["x-agent-context"])).mode, "personal");
      assert.match(JSON.stringify(e.go.modelRequests[1].body.messages), /定妆技能正文标记/);
      assert.match(JSON.stringify(e.go.modelRequests[1].body.messages), /明朝/);
      assert.ok(!e.go.paths().includes("POST /canvases/check"));
    },
  ));
