import type { GenerationOp, ModelInfo, RefKind } from "@/api/model/type";
import { refMax } from "@/utils/tasks/capabilities";

/** 预填规则只约束当前草稿，不会发给模型，也不成为用户以后的默认设置。 */
export type RecipeRule = {
  /** 草稿里显示的模板名称。 */
  title: string;
  /** 模板需要的生成方式。 */
  op: GenerationOp;
  /** 文生图设 0 时禁止参考。图生视频默认首尾两帧，图生图设 1 时仅单图，其他双图参考至少两张。 */
  imageCount?: 0 | 1 | 2;
};

/** 模型筛选和发送共用同一份最低图片要求，避免换模型时把首尾帧降为单图。 */
export function minimumRecipeImages(rule: RecipeRule): number {
  if (rule.op === "t2v" || rule.op === "t2i") return 0;
  if (rule.op === "i2v") return rule.imageCount === 1 ? 1 : 2;
  return rule.imageCount === 2 ? 2 : 1;
}

export function compatible(rule: RecipeRule, model: ModelInfo) {
  const { op } = rule;
  if (model.kind !== (op === "i2i" || op === "t2i" ? "image" : "video")) return false;
  if (!model.capabilities.ops?.includes(op)) return false;
  const required = minimumRecipeImages(rule);
  if (required === 0) return !rule.imageCount;
  return rule.imageCount !== 0 && refMax(model.capabilities, "image", op) >= required;
}

/** 校验用户当前选择的槽位。模型的参考类型开关、上限和实际素材编号由提交链路复核。 */
export function referenceIssue(rule: RecipeRule, kinds: readonly RefKind[]): string | null {
  if (rule.op === "t2v" || (rule.op === "t2i" && rule.imageCount === 0))
    return kinds.length ? "此模板只使用文字，请移除参考素材或解除模板" : null;
  const required = minimumRecipeImages(rule);
  const images = kinds.filter((kind) => kind === "image").length;
  if (rule.op === "i2v" && (images !== required || kinds.length !== required))
    return required === 1 ? "请只添加一张首帧图片" : "请按顺序添加首帧、尾帧各一张图片";
  if (rule.op === "i2i" && rule.imageCount === 1 && (images !== 1 || kinds.length !== 1))
    return "请只添加一张参考图";
  if (images < required) return required === 2 ? "请至少添加两张不同的参考图" : "请添加一张参考图";
  return null;
}
