/** 积分归属范围。 */
export type ProjectCreditScope = "canvas" | "drama";

/** 协同画布的统计口径。 */
export type CanvasCreditView = "canvas" | "personal";

/** 模型调用类别。 */
export type ProjectCreditKind = "image" | "video" | "audio" | "text" | "other";

/** 一种模型类别的实际结算小计。 */
type ProjectCreditCategory = {
  /** 类别。 */
  kind: ProjectCreditKind;
  /** 整数积分。 */
  credits: number;
};

/** 积分汇总的服务端响应。 */
export type BackendProjectCreditUsage = {
  /** 对象实际结算的积分总额。 */
  total_credits: number;
  /** 是否涵盖可能缺少归属记录的历史周期。 */
  partial_history: boolean;
  /** 按模型类别汇总。 */
  categories: ProjectCreditCategory[] | null;
  /** 按类别和模型汇总，消费高的排在前面。 */
  models:
    | (ProjectCreditCategory & {
        /** 稳定的模型标识，空串表示没有记录。 */
        model_key: string;
        /** 当前模型展示名，可回退到模型标识。 */
        model_name: string;
        /** 当前目录配置的厂商 slug。 */
        model_vendor?: string;
      })[]
    | null;
};

/** 积分汇总的页面视图。 */
export type ProjectCreditUsage = {
  /** 对象实际结算的积分总额。 */
  totalCredits: number;
  /** 是否涵盖可能缺少归属记录的历史周期。 */
  partialHistory: boolean;
  /** 按模型类别汇总。 */
  categories: ProjectCreditCategory[];
  /** 按类别和模型汇总，消费高的排在前面。 */
  models: (ProjectCreditCategory & {
    /** 稳定的模型标识，空串表示没有记录。 */
    modelKey: string;
    /** 当前模型展示名。 */
    modelName: string;
    /** 用于显示厂商 Logo 的 slug。 */
    modelVendor?: string;
  })[];
};
