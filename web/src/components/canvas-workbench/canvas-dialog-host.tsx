import { useState, type ReactNode, type ComponentProps } from "react";
import { SettingsDialog } from "@/components/setting";
import { TransferProgressDialog } from "@/components/canvas/transfer-progress-dialog";

import { ShortcutsDialog } from "./shortcuts-dialog";
import { CanvasArchiveDialog } from "./canvas-archive-dialog";
import { CanvasTaskHistory, type CanvasTasksAdapter } from "./task-history";

export type CanvasTaskHistoryState = ComponentProps<typeof CanvasTaskHistory>;
export type CanvasSettingsState = ComponentProps<typeof SettingsDialog>;
export type CanvasExportProgress = Omit<
  ComponentProps<typeof TransferProgressDialog>,
  "kind" | "chrome"
>;

export function useCanvasTaskHistory(adapter: CanvasTasksAdapter) {
  const [open, onOpenChange] = useState(false);
  return {
    taskHistory: { open, onOpenChange, adapter },
    openTaskHistory: () => onOpenChange(true),
  };
}

/** 工作台快捷键面板的受控状态。 */
export type CanvasShortcutDialogState = {
  /** 快捷键面板当前是否打开。 */
  open: boolean;
  /** 更新打开状态。 */
  onOpenChange: (open: boolean) => void;
  /** 快捷键列表按当前访问权限裁剪。 */
  scope?: "personal" | "editor" | "viewer";
  /** 是否允许提交生成任务。 */
  canGenerate?: boolean;
};

export function CanvasDialogHost({
  shortcuts,
  taskHistory,
  settings,
  exportProgress,
  archive,
  children,
}: {
  shortcuts?: CanvasShortcutDialogState;
  taskHistory?: ComponentProps<typeof CanvasTaskHistory>;
  settings?: CanvasSettingsState;
  exportProgress?: CanvasExportProgress;
  archive?: ComponentProps<typeof CanvasArchiveDialog>;
  children?: ReactNode;
}) {
  return (
    <>
      {shortcuts && <ShortcutsDialog {...shortcuts} />}
      {taskHistory && <CanvasTaskHistory {...taskHistory} />}
      {settings && <SettingsDialog {...settings} />}
      {exportProgress && <TransferProgressDialog kind="export" chrome {...exportProgress} />}
      {archive && <CanvasArchiveDialog {...archive} />}
      {children}
    </>
  );
}
