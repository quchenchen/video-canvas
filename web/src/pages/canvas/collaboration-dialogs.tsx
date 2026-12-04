import { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import {
  hasCanvasCapability,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";

import { CanvasModeDialog } from "./chrome/canvas-mode-dialog";
import { CanvasCommentThread } from "./collaboration-comments";
import { CanvasVersionHistory } from "./collaboration-history";

/** 协作会话注册到工作台的弹窗内容。 */
export function CollaborationDialogs({
  session,
  modeOpen,
  setModeOpen,
  historyOpen,
  setHistoryOpen,
  commentNode,
  setCommentNode,
  conflictsOpen,
  setConflictsOpen,
}: {
  session: CanvasSession;
  /** 关闭协作弹窗。 */
  modeOpen: boolean;
  /** 更新关闭协作弹窗状态。 */
  setModeOpen: (open: boolean) => void;
  /** 版本活动弹窗。 */
  historyOpen: boolean;
  /** 更新版本活动弹窗状态。 */
  setHistoryOpen: (open: boolean) => void;
  /** 评论面板关联的节点。 */
  commentNode: string | null;
  /** 更新评论目标。 */
  setCommentNode: (nodeId: string | null) => void;
  /** 冲突处理面板。 */
  conflictsOpen: boolean;
  /** 更新冲突面板状态。 */
  setConflictsOpen: (open: boolean) => void;
}) {
  const { comments, history, mode, conflicts } = session;
  const surface = session.collaboration;
  const undoResult = conflicts?.undoResult ?? null;
  const conflictDrafts = useMemo(
    () =>
      conflicts?.drafts.filter((edit) => edit.expired || edit.rejected || edit.conflict?.length) ??
      [],
    [conflicts?.drafts],
  );
  const conflictDialogOpen = conflictsOpen && conflictDrafts.length > 0;
  /** 最后一笔移出列表后，保留正文直到关闭动画结束。 */
  const [lastConflictDrafts, setLastConflictDrafts] = useState(conflictDrafts);
  if (conflictDialogOpen && lastConflictDrafts !== conflictDrafts) {
    setLastConflictDrafts(conflictDrafts);
  }
  useEffect(() => {
    if (conflictsOpen && !conflictDialogOpen) setConflictsOpen(false);
  }, [conflictDialogOpen, conflictsOpen, setConflictsOpen]);
  if (!surface) return null;
  return (
    <>
      {mode && hasCanvasCapability(session, "retire-collaboration") && (
        <CanvasModeDialog
          canvasId={surface.canvasId}
          active={false}
          open={modeOpen}
          onOpenChange={setModeOpen}
          beforeConfirm={session.commands.saveNow}
          onChanged={surface.finishRetirement}
          adapter={mode}
        />
      )}
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent
          variant="chrome"
          className="flex max-h-[min(88svh,720px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          <DialogHeader className="border-chrome-border shrink-0 border-b px-6 py-5 pr-14">
            <DialogTitle className="text-lg font-semibold tracking-tight">版本活动</DialogTitle>
          </DialogHeader>
          {history && (
            <DialogSession open={historyOpen}>
              <CanvasVersionHistory
                canvasId={surface.canvasId}
                epoch={surface.epoch}
                adapter={history}
                openCopy={
                  hasCanvasCapability(session, "preview-history") ? surface.openCopy : undefined
                }
                locate={(id) => {
                  const located = surface.locateNode(id);
                  if (located) setHistoryOpen(false);
                  return located;
                }}
              />
            </DialogSession>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={commentNode !== null}
        onOpenChange={(open) => {
          if (!open) setCommentNode(null);
        }}
      >
        <DialogContent
          variant="chrome"
          className="flex max-h-[min(88svh,680px)] flex-col sm:max-w-lg"
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>节点评论</DialogTitle>
            <DialogDescription>向协作成员交接这个节点。</DialogDescription>
          </DialogHeader>
          {commentNode && comments && (
            <div className="min-h-0 overflow-y-auto">
              <CanvasCommentThread
                key={commentNode}
                canvasId={surface.canvasId}
                nodeId={commentNode}
                epoch={surface.epoch}
                adapter={comments}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={undoResult !== null}
        onOpenChange={(open) => {
          if (!open) conflicts?.dismissUndo();
        }}
      >
        <DialogContent
          variant="chrome"
          className="flex max-h-[min(88svh,680px)] flex-col sm:max-w-lg"
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{undoResult?.redo ? "个人重做" : "个人撤销"}</DialogTitle>
            <DialogDescription>
              {undoResult?.redo
                ? undoResult.undoes
                  ? "已检查你最近撤销的编辑。"
                  : "当前没有可重做的编辑。"
                : undoResult?.undoes
                  ? "已检查你最近确认的一笔编辑。"
                  : "当前没有可撤销的编辑。"}
            </DialogDescription>
          </DialogHeader>
          {undoResult?.undoes && (
            <div className="min-h-0 space-y-2 overflow-y-auto text-sm">
              {undoResult.changes?.flatMap((change) =>
                (change.action
                  ? [change.action === "create" ? "恢复对象" : "删除对象"]
                  : Object.keys(change.fields ?? {})
                ).map((field) => (
                  <p key={`${change.kind}:${change.id}:${field}`}>
                    {undoResult.redo ? "已重做" : "已撤销"} · {field} · {change.id}
                  </p>
                )),
              )}
              {undoResult.skipped?.map((item) => (
                <p key={`${item.kind}:${item.id}:${item.field}`}>
                  已保留 · {item.field || "结构变更"} · {item.id}
                </p>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={conflictDialogOpen} onOpenChange={setConflictsOpen}>
        <DialogContent
          variant="chrome"
          className="flex max-h-[min(88svh,680px)] flex-col sm:max-w-lg"
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>处理协作冲突</DialogTitle>
            <DialogDescription>
              比较编辑起点、最新内容和你的草稿，再选择如何处理。
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto p-px pr-2">
            {(conflictDialogOpen ? conflictDrafts : lastConflictDrafts).map(
              ({ batch, conflict, expired, rejected, origins, reviewRevision, draftValues }) => (
                <section
                  key={batch.opId}
                  className="bg-chrome-hover ring-chrome-border grid gap-3 rounded-lg p-3 text-sm ring-1"
                >
                  {rejected && <p>服务端未接受这笔草稿，{batch.changes.length} 项改动均未保存。</p>}
                  {expired && !rejected && (
                    <p>
                      这笔草稿已超过 24 小时，涉及 {batch.changes.length}{" "}
                      项改动。应用前请确认当前画布内容。
                    </p>
                  )}
                  {conflict?.map((item) => {
                    const draft =
                      draftValues?.[item.id]?.[item.field] ??
                      batch.changes.find((change) => change.id === item.id)?.fields?.[item.field];
                    return (
                      <div key={`${item.id}:${item.field}`} className="grid gap-1 break-all">
                        <strong>{item.field || "节点或连线"}</strong>
                        {item.kind !== "edge" && surface.hasNode(item.id) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="w-fit"
                            disabled={!conflictDialogOpen}
                            onClick={() => {
                              setConflictsOpen(false);
                              surface.locateNode(item.id);
                            }}
                          >
                            定位节点
                          </Button>
                        )}
                        {item.field && (
                          <span>共同起点　{formatDraft(origins?.[item.id]?.[item.field])}</span>
                        )}
                        <span>最新内容　{formatDraft(item.value)}</span>
                        <span>我的草稿　{formatDraft(draft)}</span>
                      </div>
                    );
                  })}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={!conflictDialogOpen}
                      onClick={() => conflicts?.resolve(batch.opId, false)}
                    >
                      保留最新内容
                    </Button>
                    <Button
                      disabled={!conflictDialogOpen}
                      onClick={() => conflicts?.resolve(batch.opId, true, reviewRevision)}
                    >
                      应用我的草稿
                    </Button>
                  </div>
                </section>
              ),
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function formatDraft(value: unknown) {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "无");
}
