import type {
  AgentApprovalDto,
  AgentAskPayload,
  AgentRunStatus,
  DecideAgentApprovalReq,
} from "@/api/agent/type";
import { askQuestions, askState, buildAskDecision, emptyDraft, CUSTOM } from "./ask";
import { parseMessage } from "./chips";

/** 普通画布中，等待用户决定和运行中的补充有不同的投递时机。 */
export type ComposeAction = "send" | "steer" | "revise" | "answer" | "hold";

export function composeAction(
  status?: AgentRunStatus,
  pending?: AgentApprovalDto | null,
): ComposeAction {
  if (pending) {
    if (status === "waiting_input" && pending.kind === "ask") return "answer";
    if (status === "waiting_approval" && (pending.kind === "generate" || pending.kind === "delete"))
      return "revise";
    return "hold";
  }
  if (!status) return "send";
  return status === "running" ? "steer" : "hold";
}

/** 单个问题的可直接填写答案。复杂表单、模型和多选留给卡片，绝不隐式跳过。 */
export function inlineDecision(
  pending: AgentApprovalDto,
  text: string,
): DecideAgentApprovalReq | null {
  const answer = text.trim();
  if (
    !answer ||
    Array.from(answer).length > 2000 ||
    parseMessage(answer).some((p) => p.kind === "chip")
  )
    return null;
  if (pending.kind === "generate" || pending.kind === "delete")
    return { decision: "reject", answer };
  if (pending.kind !== "ask") return null;
  const questions = askQuestions(pending.payload as AgentAskPayload);
  const q = questions[0];
  if (questions.length !== 1 || !q || q.kind === "model" || q.multi) return null;
  const draft = emptyDraft();
  if (q.kind === "choice") {
    const option = q.options?.find((o) => o.label === answer);
    if (option?.follow || (!option && !q.allow_custom && q.options?.length)) return null;
    draft.picked = [option ? option.label : CUSTOM];
    draft.custom = answer;
  } else draft.text = answer;
  if (askState(q, draft) !== "ok") return null;
  return buildAskDecision(questions, { [q.id]: draft });
}
