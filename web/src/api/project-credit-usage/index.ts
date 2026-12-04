import service from "@/utils/requests/service";

import type {
  BackendProjectCreditUsage,
  CanvasCreditView,
  ProjectCreditScope,
  ProjectCreditUsage,
} from "./type";

/**
 * 获取当前账号有权查看的积分消耗汇总。
 * @param scope 画布或整部短剧
 * @param projectId 对象 ID
 * @param signal 切换对象或离开时取消请求
 * @param view 协同画布的总量或个人口径
 * @returns 已结算积分、分类小计与模型明细
 */
export async function getProjectCreditUsage(
  scope: ProjectCreditScope,
  projectId: string,
  signal: AbortSignal,
  view?: CanvasCreditView,
): Promise<ProjectCreditUsage> {
  const path = scope === "canvas" ? "canvas" : "dramas";
  const data = await service.get<BackendProjectCreditUsage>(
    `/${path}/${encodeURIComponent(projectId)}/credit-usage`,
    scope === "canvas" && view ? { view } : undefined,
    { signal, silent: true },
  );
  return mapCreditUsage(data);
}

export function mapCreditUsage(data: BackendProjectCreditUsage): ProjectCreditUsage {
  return {
    totalCredits: data.total_credits,
    partialHistory: data.partial_history,
    categories: data.categories ?? [],
    models: (data.models ?? []).map((row) => ({
      kind: row.kind,
      modelKey: row.model_key,
      modelName: row.model_name,
      modelVendor: row.model_vendor,
      credits: row.credits,
    })),
  };
}
