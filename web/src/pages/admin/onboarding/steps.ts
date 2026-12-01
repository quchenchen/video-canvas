import type { ChannelOption, ConfigListItem } from "@/api/admin/ai/type";

/** 可用模型清单的读取结果。 */
export type Availability = "loading" | "error" | "empty" | "ready";

/** 渠道页按真实配置选出当前可执行的步骤。 */
export type ChannelGuide =
  /** 通过现有渠道深链切换到可用渠道。 */
  | { step: "select"; /** 渠道 key */ channel: string }
  /** 通过现有模型深链打开唯一的 Agent 配置。 */
  | { step: "draft"; /** 模型 key */ model: string }
  /** 复用当前页面已有操作或显示权限说明。 */
  | {
      /** 气泡对应的操作 */
      step:
        | "new-channel"
        | "key"
        | "enable-channel"
        | "new-model"
        | "draft-list"
        | "restricted"
        | "channel-error";
    };

/** 跨页面显示的引导步骤。 */
export type GuideStep =
  | ChannelGuide
  /** 总览入口、小镜交接或清单读取失败。 */
  | { /** 气泡对应的操作 */ step: "intro" | "assistant" | "retry" };

/** 用于判断渠道是否可用于 Agent 配置的字段。 */
type SetupChannel = Pick<ChannelOption, "key" | "enabled" | "secret_set">;

/** 用于定位已有 Agent 配置的字段。 */
type SetupModel = Pick<ConfigListItem, "key" | "channel" | "kind">;

/** 按已选渠道、已有 Agent 配置和当前角色选择下一步。 */
export function channelGuide(
  selected: SetupChannel | null,
  channels: readonly SetupChannel[],
  models: readonly SetupModel[],
  canWrite: boolean,
): ChannelGuide {
  const available = channels.filter((channel) => channel.enabled && channel.secret_set);
  const agents = models.filter((model) => model.kind === "agent");
  if (!selected || !available.some((channel) => channel.key === selected.key)) {
    const preferred =
      available.find((channel) => agents.some((model) => model.channel === channel.key)) ??
      available[0];
    if (preferred) return { step: "select", channel: preferred.key };
    if (!canWrite) return { step: "restricted" };
    if (!selected) return { step: "new-channel" };
    return { step: selected.enabled ? "key" : "enable-channel" };
  }
  const drafts = agents.filter((model) => model.channel === selected.key);
  if (drafts.length === 1) return { step: "draft", model: drafts[0].key };
  if (drafts.length > 1) return { step: "draft-list" };
  return { step: "new-model" };
}

/** 配置的完成条件来自小镜所用的模型清单。 */
export function guideStep(
  availability: Availability,
  onChannels: boolean,
  channel: ChannelGuide | null,
): GuideStep | null {
  if (availability === "loading") return null;
  if (availability === "error") return { step: "retry" };
  if (availability === "ready") return { step: "assistant" };
  return onChannels ? channel : { step: "intro" };
}

/** 当前管理员在本浏览器看过的引导进度。 */
export type GuideProgress = "unseen" | "started" | "completed";

const progressKey = (userId: number) => "vc.admin-agent-onboarding.v1." + userId;

/** 存储失败时取消自动提示，手动引导仍可用。 */
export function readGuideProgress(
  userId: number | null,
  storage?: Pick<Storage, "getItem"> | null,
): GuideProgress {
  if (userId === null) return "completed";
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) return "completed";
    const value = target.getItem(progressKey(userId));
    return value === "started" || value === "completed" ? value : "unseen";
  } catch {
    return "completed";
  }
}

/** 记录自动提示或完成交接。 */
export function writeGuideProgress(
  userId: number | null,
  value: Exclude<GuideProgress, "unseen">,
  storage?: Pick<Storage, "setItem"> | null,
) {
  if (userId === null) return;
  try {
    const target = storage === undefined ? window.localStorage : storage;
    target?.setItem(progressKey(userId), value);
  } catch {
    /** 管理员仍可在本次后台会话内继续。 */
  }
}
