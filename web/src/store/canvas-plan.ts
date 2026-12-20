import { deliverSkillTo, type SkillDelivery } from "@/store/skill-mount";
import { getCurrentUserId } from "@/utils/storage/user-id";
import { serializeChip } from "@/utils/agent/chips";

export const buildCanvasRequest =
  "请根据这份小镜方案，在当前画布搭建所需节点和连线，复用已有内容，保留无关节点。仅做搭建和生成前检查，不删除内容、不提交生成。";

/** 只有用户在独立对话中明确点击继续才签发。正文、授权均不从路由或存储恢复。 */
let intent: { ticket: string; canvasId: string; owner: string; expires: number } | undefined;

export function authorizeCanvasPlan(canvasId: string, delivery: SkillDelivery) {
  const owner = getCurrentUserId();
  if (
    !owner ||
    !delivery.text?.trim() ||
    !canvasId ||
    canvasId === "0" ||
    canvasId === "personal" ||
    delivery.directorNodeId ||
    delivery.createDirectorIfMissing
  )
    throw new Error("请重新选择画布和方案");
  const length = delivery.skills.reduce(
    (n, s) => n + serializeChip({ type: "skill", id: s.name, name: s.title }).length + 1,
    delivery.text.length,
  );
  if (length > 20000)
    throw new Error("方案超过单条消息长度，请返回并新建画布，以文本节点保存完整方案。");
  const ticket = deliverSkillTo(canvasId, delivery);
  intent = { ticket, canvasId, owner, expires: Date.now() + 60_000 };
  return { canvasPlan: ticket };
}

/** 目标打开失败后只保留内容，重试加载不能触发计费。 */
export function cancelCanvasPlan(ticket: string) {
  if (intent?.ticket === ticket) intent = undefined;
}

/** 先消费再发送，切换账号、手动进入、刷新、历史重放和超时都只能留下普通草稿。 */
export function claimCanvasPlan(canvasId: string, ticket: string, navigation: unknown) {
  if (!intent || intent.ticket !== ticket) return false;
  const current = intent;
  intent = undefined;
  return (
    current.canvasId === canvasId &&
    current.owner === getCurrentUserId() &&
    current.expires > Date.now() &&
    navigation === ticket
  );
}
