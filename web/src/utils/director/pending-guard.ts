// 未记录的临时姿态保护：开始预演或导出前提示记录为关键帧或放弃，不静默使用或写入。
import { toast } from "sonner";

import { useDirectorStore } from "@/store/director";

/** 存在未记录临时姿态时弹提示并返回 true（调用方应中止预演/导出） */
export function blockOnPendingPose(): boolean {
  const state = useDirectorStore.getState();
  if (Object.keys(state.pending).length === 0) return false;
  toast.warning("存在未记录的临时姿态：按 K 记录为关键帧，或放弃后再预演/导出", {
    id: "director-pending-pose",
    action: {
      label: "放弃临时姿态",
      onClick: () => useDirectorStore.getState().clearPending(),
    },
  });
  return true;
}
