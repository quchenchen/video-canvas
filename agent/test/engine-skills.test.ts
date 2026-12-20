import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { withEngine, type Env } from "./engine-helpers.ts";
import type { AgentError } from "../src/engine/errors.ts";

const casting = "@[定妆](skill:casting)";
const shot = "@[运镜](skill:shot)";
const skillContext = (message: string) =>
  [
    message.includes("(skill:casting)") ? "定妆正文标记" : "",
    message.includes("(skill:shot)") ? "运镜正文标记" : "",
  ]
    .filter(Boolean)
    .join("\n");
const input = (e: Env, i: number) => JSON.stringify(e.go.modelRequests[i].body.messages);
const reloads = (e: Env) =>
  e.go.seen.filter((r) => r.path.endsWith("/runs/prepare") && r.body.interjection);

test("显式技能仅随本次运行发送，每次模型请求一份，原消息、标题和下次对话无正文", () =>
  withEngine(
    {
      turns: [
        { tools: [{ id: "state", name: "canvas_get_state" }] },
        { text: "完成" },
        { text: "继续" },
      ],
      skillContext,
    },
    async (e) => {
      const message = casting + " @[改了名字](skill:casting) 根据剧本分析";
      await e.start({ message });
      await e.engine.idle();
      assert.equal(e.persisted("message.user")[0].text, message);
      assert.doesNotMatch(JSON.stringify(e.events), /正文标记/);
      for (const i of [0, 1]) assert.equal(input(e, i).match(/定妆正文标记/g)?.length, 1);
      assert.equal(reloads(e).length, 0);
      await e.start({ message: "普通后续" });
      await e.engine.idle();
      assert.doesNotMatch(input(e, 2), /正文标记/);
      assert.match(input(e, 2), /根据剧本分析/);
      assert.doesNotMatch(
        JSON.stringify(e.go.seen.filter((s) => s.headers["x-agent-purpose"] === "title")),
        /正文标记/,
      );
    },
    { autoTitle: true },
  ));

test("显式技能随已读插话进入下一次请求，按实际技能名合并、去重、复用", () =>
  withEngine(
    {
      turns: [
        { tools: [{ id: "state", name: "canvas_get_state" }] },
        { tools: [{ id: "state2", name: "canvas_get_state" }] },
        { text: "完成" },
      ],
      tools: {
        canvas_get_state: async () => {
          await sleep(300);
          return { content: "已读取" };
        },
      },
      skillContext,
    },
    async (e) => {
      const r = await e.start({ message: casting });
      for (let i = 0; i < 200 && !e.go.paths().some((p) => p.includes("/tools/")); i++)
        await sleep(20);
      assert.ok(e.go.paths().some((p) => p.includes("/tools/")));
      await e.engine.interject("1", r.id, shot + " @[另一个标题](skill:casting) 只改变机位");
      await e.engine.idle();
      assert.doesNotMatch(input(e, 0), /运镜正文标记/);
      for (const i of [1, 2]) {
        assert.equal(input(e, i).match(/定妆正文标记/g)?.length, 1);
        assert.equal(input(e, i).match(/运镜正文标记/g)?.length, 1);
      }
      assert.deepEqual(
        reloads(e).map((x) => x.body),
        [{ message: casting + " " + shot, interjection: true }],
      );
    },
  ));

test("等待审批的补充技能直到继续运行才生效，同时恢复最初选中的技能", () =>
  withEngine(
    {
      turns: [
        { tools: [{ id: "g", name: "generate_media", args: { items: [{ nodeId: "n1" }] } }] },
        { text: "完成" },
      ],
      propose: {
        generate: {
          payload: { items: [{ node_id: "n1", price: 5 }], quote_credits: 5 },
          quote_credits: 5,
          summary: "生成",
          content: "等待确认",
        },
      },
      skillContext,
    },
    async (e) => {
      const r = await e.start({ message: casting, budgetCredits: 20 });
      await e.engine.idle();
      assert.equal(e.run(r.id).status, "waiting_approval");
      await e.engine.interject("1", r.id, shot);
      assert.equal(reloads(e).length, 0);
      await e.engine.decide("1", e.store.listApprovals(r.id)[0].id, { decision: "reject" });
      await e.engine.idle();
      assert.equal(input(e, 1).match(/定妆正文标记/g)?.length, 1);
      assert.equal(input(e, 1).match(/运镜正文标记/g)?.length, 1);
      assert.equal(reloads(e).length, 1);
    },
  ));

test("显式技能超预算返回具体业务错误，禁止丢失技能后继续运行", () =>
  withEngine(
    { turns: [], prepareError: { status: 400, code: 10001, msg: "技能 casting 正文超出预算" } },
    async (e) => {
      await assert.rejects(
        e.start({ message: casting }),
        (error: AgentError) => error.code === 10001 && /casting/.test(error.message),
      );
      assert.equal(e.go.modelRequests.length, 0);
      assert.equal(e.persisted("run.status").at(-1)?.status, "failed");
    },
  ));

test("显式技能没有正文时拒绝启动，不能因平台版本不匹配静默降级", () =>
  withEngine({ turns: [] }, async (e) => {
    await assert.rejects(
      e.start({ message: casting }),
      (error: AgentError) => error.code === 10001 && /casting/.test(error.message),
    );
    assert.equal(e.go.modelRequests.length, 0);
  }));

test(
  "运行中技能已停用，插话载入失败时告知具体名称，不能跳过技能继续请求模型",
  { timeout: 10000 },
  () =>
    withEngine(
      {
        turns: [{ tools: [{ id: "state", name: "canvas_get_state" }] }, { text: "不应发送" }],
        tools: {
          canvas_get_state: async () => {
            await sleep(300);
            return { content: "已读取" };
          },
        },
        skillContext,
      },
      async (e) => {
        const r = await e.start();
        for (let i = 0; i < 200 && !e.go.paths().some((p) => p.includes("/tools/")); i++)
          await sleep(20);
        assert.ok(e.go.paths().some((p) => p.includes("/tools/")));
        e.go.setPrepareError({ status: 400, code: 10001, msg: "技能 shot 已停用" });
        await e.engine.interject("1", r.id, shot);
        await e.engine.idle();
        assert.equal(e.run(r.id).status, "failed");
        assert.match(e.run(r.id).errorMessage, /shot 已停用/);
        assert.equal(e.go.modelRequests.length, 1);
      },
    ),
);
