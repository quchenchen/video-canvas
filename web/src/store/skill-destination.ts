import type { SkillDelivery } from "@/store/skill-mount";
import { getCurrentUserId } from "@/utils/storage/user-id";

type Destination = "canvas" | "image" | "continue";

/** 用户主动前往选择页时，临时保存这一份输入。原文不写进 URL、持久化存储或其他账号。 */
let pending:
  | { kind: Destination; user: string; delivery: SkillDelivery; expires: number }
  | undefined;
export function stageSkillDestination(delivery: SkillDelivery, kind: Destination = "canvas") {
  const user = getCurrentUserId();
  if (!user) throw new Error("登录已失效，请重新登录");
  pending = {
    kind,
    user,
    delivery: {
      skills: delivery.skills.map(({ name, title }) => ({ name, title })),
      text: delivery.text,
    },
    expires: Date.now() + 15 * 60 * 1000,
  };
}
export function stagedSkillDestination(kind: Destination = "canvas") {
  if (!pending || getCurrentUserId() !== pending.user || pending.expires <= Date.now()) {
    pending = undefined;
    return null;
  }
  return pending.kind === kind ? pending.delivery : null;
}
export function clearSkillDestination(delivery: SkillDelivery | null) {
  if (pending?.delivery === delivery) pending = undefined;
}
