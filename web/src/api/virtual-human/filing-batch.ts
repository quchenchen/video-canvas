import service from "@/utils/requests/service";

export const FILING_BATCH_LIMIT = 20;
export type FilingBatchMode = "each" | "new" | "existing";
export type FilingBatchAction = "retry" | "refresh" | "pause" | "resume";
export type FilingBatchInput = {
  request_key?: string;
  /** 选定渠道，省略时使用所有可用渠道。 */
  channels?: string[];
  mode: FilingBatchMode;
  human_id?: string;
  name?: string;
  items: {
    asset_id: number;
    name?: string;
    skip?: boolean;
    skip_reason?: "image_limit" | "human_limit";
  }[];
};
export type FilingBatchEvent = {
  phase: string;
  attempt: number;
  message?: string;
  code?: string;
  request_id?: string;
  created_at: string;
  next_at?: string;
  action?: string;
  duration_ms?: number;
  http_status?: number;
};
export type FilingBatchItem = {
  /** 这条备案记录所在渠道。 */
  channel?: string;
  asset_id: string;
  image_id?: string;
  human_id?: string;
  name: string;
  state: string;
  phase?: string;
  elapsed_ms?: number;
  reason?: string;
  can_retry?: boolean;
  /** 图片只有当前渠道记录时可更换。 */
  can_replace?: boolean;
  can_refresh?: boolean;
  next_at?: string;
  updated_at?: string;
  diagnostic?: { message: string; code?: string; request_id?: string; reference_id?: string };
  events?: FilingBatchEvent[];
};
export type FilingBatch = {
  id: string;
  mode: FilingBatchMode;
  created_at: string;
  paused: boolean;
  items: FilingBatchItem[];
};
export type FilingBatchPage = { items: FilingBatch[]; before?: string };
export type FilingChannelStats = {
  channel: string;
  pending: number;
  active: number;
  failed: number;
  completed_tasks: number;
  avg_task_ms: number;
  provider_calls: number;
  avg_provider_ms: number;
  failure_reasons: { code: string; count: number }[];
};

const BATCHES = "/virtual-human-filings/batches";
export const previewFilingBatch = (input: FilingBatchInput) =>
  service.post<FilingBatchItem[]>(`${BATCHES}/preview`, input);
export const submitFilingBatch = (input: FilingBatchInput) =>
  service.post<FilingBatch>(BATCHES, input);
export const listFilingBatches = (status: string, before?: string) =>
  service.get<FilingBatchPage>(BATCHES, { status, before });
export const getFilingBatch = (id: string, silent = false) =>
  service.get<FilingBatch>(`${BATCHES}/${id}`, undefined, { silent });
export const actOnFilingBatch = (id: string, action: FilingBatchAction) =>
  service.post<FilingBatch>(`${BATCHES}/${id}/actions/${action}`);
export const exportFilingBatch = (id: string) => service.get<string>(`${BATCHES}/${id}/export`);
export const getAdminFilingBatch = (id: string, signal?: AbortSignal) =>
  service.get<FilingBatch>(`/admin/ai/filing-batches/${encodeURIComponent(id)}`, undefined, {
    signal,
    silent: true,
  });
export const getFilingChannelStats = (signal?: AbortSignal) =>
  service.get<FilingChannelStats[]>("/admin/ai/filing-channel-stats", undefined, {
    signal,
    silent: true,
  });
