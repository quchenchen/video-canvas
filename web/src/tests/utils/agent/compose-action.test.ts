import { test, expect } from "bun:test";
import type { AgentApprovalDto, AgentAskPayload } from "@/api/agent/type";
import { composeAction, inlineDecision } from "@/utils/agent/compose-action";

const ask = (payload: Partial<AgentAskPayload>): AgentApprovalDto => ({
  id: "q",
  run_id: "r",
  kind: "ask",
  status: "pending",
  payload: { kind: "choice", options: ["横屏", "竖屏"], question: "画幅", ...payload },
  decision: null,
  expires_at: "",
  quote_credits: 0,
});
test("问题与审批事件还没对齐时不能发送", () => {
  expect(composeAction("running", ask({}))).toBe("hold");
  expect(composeAction("waiting_approval", ask({}))).toBe("hold");
  expect(composeAction("waiting_input")).toBe("hold");
  expect(composeAction("running")).toBe("steer");
  expect(composeAction()).toBe("send");
});
test("输入框不能越过卡片的合法性和必答项", () => {
  expect(inlineDecision(ask({}), "横屏")?.answers).toEqual([{ id: "1", value: "横屏" }]);
  expect(inlineDecision(ask({}), "未知")).toBeNull();
  expect(inlineDecision(ask({ allow_custom: true }), "2.39:1")?.answer).toBe("2.39:1");
  expect(inlineDecision(ask({ kind: "number" }), "不确定")).toBeNull();
  expect(inlineDecision(ask({ kind: "url" }), "javascript:alert(1)")).toBeNull();
  expect(inlineDecision(ask({ kind: "model" }), "模型名")).toBeNull();
  expect(inlineDecision(ask({ kind: "text" }), "@[位置](node:i)")).toBeNull();
  const q = { id: "a", kind: "text" as const, question: "镜头", required: true };
  expect(inlineDecision(ask({ questions: [q, { ...q, id: "b" }] }), "两秒")).toBeNull();
});
