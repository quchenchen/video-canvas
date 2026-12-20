import { parseCard, type AgentCard } from "./card";
import { parseMessage, serializeChip } from "./chips";
import type { AgentSessionState } from "./session-state";
import type { TimelineItem } from "./timeline";

/** 用户主动选择的一轮已完成答复。userText 只供提取首条消息和已读插话中的技能。 */
export type CompletedReply = {
  runId: string;
  text: string;
  userText: string;
};

function cardText(card: AgentCard) {
  const rows =
    card.kind === "table"
      ? [
          card.columns.join(" | "),
          ...card.rows.map((row) => row.cells.map((cell) => cell.text).join(" | ")),
        ]
      : card.rows.map((row) =>
          [row.label, row.value, row.sub, row.badge].filter(Boolean).join(" · "),
        );
  return [card.title, ...rows, ...card.notes.map((note) => note.text)].join("\n");
}

/** 只补充首次出现的技能标签，不把插话原文、附件或其他引用带入画布。 */
function withSteerSkills(first: string, read: string[]) {
  const extra = new Map<string, string>();
  for (const text of read) {
    for (const part of parseMessage(text)) {
      if (part.kind === "chip" && part.chip.type === "skill" && !extra.has(part.chip.id))
        extra.set(part.chip.id, serializeChip(part.chip));
    }
  }
  for (const part of parseMessage(first)) {
    if (part.kind === "chip" && part.chip.type === "skill") extra.delete(part.chip.id);
  }
  return [first, [...extra.values()].join(" ")].filter(Boolean).join("\n");
}

/** 只从同一运行的已落库事件取最终答复与卡片正文。复制按钮仍使用原始答复，不包含额外字段。 */
export function completedReplies(
  events: AgentSessionState["events"],
  runs: AgentSessionState["runs"],
) {
  const replies = new Map<string, CompletedReply>();
  const cards = new Map<string, string[]>();
  const steers = new Map<string, { pending: Map<string, string>; read: string[] }>();
  for (const event of events) {
    const { run_id: runId, type } = event;
    if (!runId || runs[runId]?.status !== "succeeded") continue;
    const data = event.data ?? {};
    if (type === "steer.read" || type === "steer.dropped") {
      const queue = steers.get(runId);
      if (!queue || !Array.isArray(data.ids)) continue;
      for (const id of data.ids) {
        const text = queue.pending.get(id);
        if (type === "steer.read" && text) queue.read.push(text);
        queue.pending.delete(id);
      }
      continue;
    }
    if (type !== "message.user" && type !== "message.done" && type !== "card.shown") continue;
    const text = typeof data.text === "string" ? data.text : "";
    if (type === "message.user" && data.steer) {
      if (typeof data.id === "string" && data.id) {
        const queue = steers.get(runId) ?? { pending: new Map<string, string>(), read: [] };
        queue.pending.set(data.id, text);
        steers.set(runId, queue);
      }
      continue;
    }
    const reply = replies.get(runId) ?? { runId, userText: "", text: "" };
    if (type === "message.user" && !reply.userText) reply.userText = text;
    if (type === "message.done" && text.trim()) reply.text = text;
    if (type === "card.shown") {
      const card = parseCard(data.card);
      if (card) {
        const visible = cards.get(runId) ?? [];
        visible.push(cardText(card));
        cards.set(runId, visible);
      }
    }
    replies.set(runId, reply);
  }
  for (const [id, reply] of replies) {
    const read = steers.get(id)?.read;
    if (read?.length) reply.userText = withSteerSkills(reply.userText, read);
    const visible = cards.get(id);
    if (visible) reply.text = [...visible, reply.text].filter(Boolean).join("\n\n");
    if (!reply.text.trim()) replies.delete(id);
  }
  return replies;
}

type RunSummaryItem = Extract<TimelineItem, { type: "run-summary" }>;

/** 消息流要画的一项：普通消息，或一轮回答下面的底栏 */
export type FlowEntry =
  | {
      kind: "item";
      key: string;
      item: TimelineItem;
      /** 这段回答的复制按钮挪到了底栏上，它自己不再显示悬停复制 */
      copied: boolean;
    }
  | {
      kind: "footer";
      key: string;
      runId: string;
      /** 这一轮改过画布才有 */
      summary?: RunSummaryItem;
      /** 底栏「复制」复制的内容：这一轮最后一段回答，没有就是空串 */
      copyText: string;
    };

/**
 * 把每轮运行收尾的「改动摘要」和「反馈位」合成回答下面的一行底栏（设计稿 6.12）：
 * 左边改动胶囊，右边复制、👍、👎。复制的是这一轮最后一段回答，往回找到这一轮的用户消息为止，不跨轮。
 */
export function withRunFooters(items: readonly TimelineItem[]): FlowEntry[] {
  const out: FlowEntry[] = [];
  for (const item of items) {
    if (item.type !== "run-summary" && item.type !== "run-feedback") {
      out.push({ kind: "item", key: item.key, item, copied: false });
      continue;
    }
    const last = out.at(-1);
    if (last?.kind === "footer" && last.runId === item.runId) {
      if (item.type === "run-summary") last.summary = item;
      continue;
    }
    let copyText = "";
    for (let i = out.length - 1; i >= 0; i--) {
      const e = out[i];
      if (e.kind !== "item" || e.item.type === "user") break;
      if (e.item.type === "assistant" && e.item.text) {
        copyText = e.item.text;
        e.copied = true;
        break;
      }
    }
    out.push({
      kind: "footer",
      key: `foot-${item.runId}`,
      runId: item.runId,
      summary: item.type === "run-summary" ? item : undefined,
      copyText,
    });
  }
  return out;
}
