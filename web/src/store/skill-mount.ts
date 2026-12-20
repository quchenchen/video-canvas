import { getCurrentUserId } from "@/utils/storage/user-id";

/** 用户显式选择的技能，权限与正文在服务端校验、加载。 */
export type MountedSkill = {
  /** 目录中的唯一名。 */
  name: string;
  /** 输入框里的显示名。 */
  title: string;
};

/** 交给一个明确目的地的草稿片段，不包含历史、附件和登录凭证。 */
export type SkillDelivery = {
  /** 按用户选择顺序排列。 */
  skills: MountedSkill[];
  /** 指定导演台后仅允许对应的节点小镜接收，不能回退到普通画布。 */
  directorNodeId?: string;
  /** 选择时画布没有导演台，允许编辑器在再次核对后创建预留编号。 */
  createDirectorIfMissing?: boolean;
  /** 用户主动带入的示例或文字。 */
  text?: string;
};

/** 一次性交接的接收范围。 */
type Receipt = {
  /** 区分先后两次选择，防止迟到的确认清除下一批。 */
  id: string;
  /** 仅用于本地账号隔离。 */
  user: string;
  /** 过期时间，毫秒。 */
  expires: number;
};

/** 新画布或独立对话的未消费交接。 */
type Transfer = Receipt & {
  /** 明确的画布编号或 personal。 */
  target: string;
  /** 创建命令已派发，保存失败、组件重挂或刷新时禁止再次派发。 */
  creationStarted?: boolean;
  /** 待插入的内容。 */
  delivery: SkillDelivery;
};

/** 在工作台里主动打开广场的来源。 */
type SkillOrigin = {
  /** 工作流依赖的上下文，不能从可变的显示名推断。 */
  kind: "personal" | "director" | "editor";
  /** 原对话所在工作台，仅用于描述去向。 */
  label: string;
};
type Origin = Receipt & SkillOrigin;

const DELIVERY_KEY = "video-canvas:skill-delivery";
const ORIGIN_KEY = "video-canvas:skill-origin";
const TTL = 15 * 60 * 1000;

/** 同一标签页的导航直接交接，隐私模式禁用 sessionStorage 也能使用。 */
let localTransfer: Transfer | null = null;

function receipt(): Receipt {
  const user = getCurrentUserId();
  if (!user) throw new Error("登录已失效，请重新登录后再选择技能");
  return { id: crypto.randomUUID(), user, expires: Date.now() + TTL };
}

function valid(ticket: Receipt | null): ticket is Receipt {
  return (
    !!ticket &&
    !!ticket.id &&
    ticket.expires > Date.now() &&
    !!ticket.user &&
    ticket.user === getCurrentUserId()
  );
}

function restore<T extends Receipt>(key: string): T | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) ?? "null") as T | null;
    if (valid(value)) return value;
    if (value) window.sessionStorage.removeItem(key);
  } catch {
    /** 不可读的交接不应阻止工作台正常打开。 */
  }
  return null;
}

function normalize(delivery: SkillDelivery, target?: string): SkillDelivery {
  const { skills, text, directorNodeId, createDirectorIfMissing } = delivery;
  // 小镜可将独立对话中的一条完整答复带到指定画布。原输入框回传、独立对话和导演台仍要求挂载技能。
  const canvasText =
    target &&
    target.trim() === target &&
    target !== "personal" &&
    target !== "0" &&
    !directorNodeId &&
    typeof text === "string" &&
    text.trim();
  if (
    !Array.isArray(skills) ||
    (!skills.length && !canvasText) ||
    skills.some(
      (s) =>
        typeof s?.name !== "string" ||
        !s.name ||
        /[)\s]/.test(s.name) ||
        typeof s.title !== "string",
    ) ||
    (directorNodeId !== undefined &&
      (typeof directorNodeId !== "string" || !directorNodeId.trim())) ||
    (createDirectorIfMissing !== undefined && typeof createDirectorIfMissing !== "boolean") ||
    (createDirectorIfMissing &&
      (!directorNodeId || skills.length !== 1 || skills[0].name !== "sculta-3d")) ||
    (text !== undefined && typeof text !== "string")
  ) {
    throw new Error("技能选择无效，请重新选择");
  }
  const unique = new Map<string, MountedSkill>();
  for (const { name, title } of skills) unique.set(name, { name, title });
  return {
    skills: [...unique.values()],
    ...(text && { text }),
    ...(directorNodeId && { directorNodeId }),
    ...(createDirectorIfMissing && { createDirectorIfMissing }),
  };
}

/**
 * 用户主动选定目标后才写入。新窗口需先写到该窗口再导航，写入失败让调用方回退到当前页。
 * @param target 目标画布编号或 personal
 * @param delivery 待插入的技能和示例
 * @param destination 新建的同源空白窗口
 * @returns 本次交接的唯一编号，用于核对随本次操作授予的一次性权限。
 */
export function deliverSkillTo(target: string, delivery: SkillDelivery, destination?: Window) {
  if (!target) throw new Error("请选择目标会话");
  if (delivery.skills.some((skill) => skill.name === "sculta-3d") && !delivery.directorNodeId)
    throw new Error("请先选择 3D 导演台");
  if (target === "personal" && delivery.directorNodeId) throw new Error("请先选择导演台所在的画布");
  const transfer = { ...receipt(), target, delivery: normalize(delivery, target) };
  if (destination && destination !== window) {
    destination.sessionStorage.setItem(DELIVERY_KEY, JSON.stringify(transfer));
  } else {
    localTransfer = transfer;
  }
  return transfer.id;
}

/** 输入框未就绪或模型请求失败时，选择继续保留。 */
export function readSkillDelivery(target: string): Transfer | null {
  if (!valid(localTransfer)) localTransfer = null;
  const transfer = localTransfer ?? restore<Transfer>(DELIVERY_KEY);
  if (!transfer || transfer.target !== target) return null;
  try {
    return { ...transfer, delivery: normalize(transfer.delivery, target) };
  } catch {
    return null;
  }
}

/**
 * 已派发创建时锁住这次选择，复用唯一现有节点或保存成功后才允许输入框接收。
 * 始终保留最初的账号和时限，迟到的保存结果不能改写新选择。
 */
export function updateDirectorDelivery(
  transfer: Transfer,
  step: "creating" | { nodeId: string },
): boolean {
  const current = readSkillDelivery(transfer.target);
  if (!current || current.id !== transfer.id || !current.delivery.createDirectorIfMissing)
    return false;
  if (step === "creating") {
    if (current.creationStarted) return false;
    current.creationStarted = true;
  } else {
    if (
      !step.nodeId ||
      (current.creationStarted && current.delivery.directorNodeId !== step.nodeId)
    )
      return false;
    delete current.creationStarted;
    delete current.delivery.createDirectorIfMissing;
    current.delivery.directorNodeId = step.nodeId;
  }
  if (localTransfer?.id === current.id) localTransfer = current;
  else {
    try {
      window.sessionStorage.setItem(DELIVERY_KEY, JSON.stringify(current));
    } catch {
      return false;
    }
  }
  return true;
}

/** 编辑器成功插入后再消费这一批。 */
export function acknowledgeSkillDelivery(transfer: Transfer) {
  if (localTransfer?.id === transfer.id) localTransfer = null;
  if (restore<Transfer>(DELIVERY_KEY)?.id === transfer.id)
    window.sessionStorage.removeItem(DELIVERY_KEY);
}

function channel(ticket: Receipt) {
  return new BroadcastChannel("video-canvas:skill-reply:" + ticket.id);
}

/** 从具体输入框打开技能广场。来源会话或编辑器切换时调用返回的清理函数让旧请求失效。 */
export function openSkillsForEditor(
  source: SkillOrigin,
  receive: (delivery: SkillDelivery) => boolean,
) {
  const origin = { ...receipt(), kind: source.kind, label: source.label };
  if (typeof BroadcastChannel === "undefined")
    throw new Error("浏览器不支持跨页选择，请使用输入框中的技能菜单");
  const reply = channel(origin);
  const tab = window.open("", "_blank");
  if (!tab) {
    reply.close();
    throw new Error("浏览器拦截了技能广场，请允许新标签页或使用技能菜单");
  }
  const stop = () => {
    reply.close();
    window.clearTimeout(timer);
  };
  const timer = window.setTimeout(stop, TTL);
  reply.onmessage = ({ data }) => {
    let accepted = false;
    try {
      accepted = valid(origin) && data?.user === origin.user && receive(normalize(data.delivery));
    } finally {
      reply.postMessage({ accepted });
      stop();
    }
  };
  try {
    tab.opener = null;
    tab.sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
    tab.location.href = "/skills";
  } catch {
    stop();
    tab.close();
    throw new Error("无法打开技能广场，请使用输入框中的技能菜单");
  }
  return stop;
}

/** 从工作台打开时显示明确的返回目标，侧栏或独立打开时为空。 */
export function getSkillOrigin() {
  const origin = restore<Origin>(ORIGIN_KEY);
  if (!origin) return null;
  const { kind, label } = origin;
  if (kind === "personal" || kind === "director" || kind === "editor")
    return { kind, label: typeof label === "string" && label.trim() ? label : "原对话" };
  // 旧标签页未保存来源类型，普通技能仍回原输入框，依赖画布的工作流需明确选择目标。
  return { kind: "legacy" as const, label: "原对话" };
}

/** 原会话成功插入后才关闭广场。失效与超时均保留当前页面，禁止转交到其他会话。 */
export async function returnSkillToOrigin(delivery: SkillDelivery): Promise<void> {
  const origin = restore<Origin>(ORIGIN_KEY);
  if (!origin) throw new Error("原对话已失效，请回到原对话重新打开技能广场");
  const normalized = normalize(delivery);
  const reply = channel(origin);
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("原对话已关闭或切换，请回到原对话重新选择"));
      const timer = window.setTimeout(fail, 5000);
      reply.onmessage = ({ data }) => {
        window.clearTimeout(timer);
        if (data?.accepted === true && valid(origin)) resolve();
        else fail();
      };
      reply.postMessage({ user: origin.user, delivery: normalized });
    });
    window.sessionStorage.removeItem(ORIGIN_KEY);
    window.close();
  } finally {
    reply.close();
  }
}
