import { useEffect, useRef, useState } from "react";
import type { CanvasArchivePreviewDto } from "@/api/canvas/type";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/admin-ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/utils/requests/request";
import type { CanvasArchiveAdapter, CanvasSessionCommands } from "./canvas-session";

export function CanvasArchiveDialog({
  open,
  onOpenChange,
  saveNow,
  adapter,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  saveNow: CanvasSessionCommands["saveNow"];
  adapter: CanvasArchiveAdapter;
}) {
  const [impact, setImpact] = useState<CanvasArchivePreviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const saveRef = useRef(saveNow);
  useEffect(() => {
    saveRef.current = saveNow;
  }, [saveNow]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    const load = async () => {
      if (request.signal.aborted) return;
      try {
        if (!(await saveRef.current())) throw new Error("请先保存修改并处理冲突。");
        if (request.signal.aborted) return;
        const preview = await adapter.preview(request.signal);
        if (!request.signal.aborted) setImpact(preview);
      } catch (failure) {
        if (request.signal.aborted) return;
        setLoadFailed(true);
        setError(failure instanceof Error ? failure.message : "无法读取归档影响范围。");
      }
    };
    queueMicrotask(() => void load());
    return () => request.abort();
  }, [adapter, attempt, open]);

  const close = () => {
    setImpact(null);
    setError(null);
    setLoadFailed(false);
    onOpenChange(false);
  };
  const confirm = async () => {
    if (busy || !impact) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await saveRef.current())) {
        setError("请先保存修改并处理冲突。");
        return;
      }
      await adapter.archive(impact);
      close();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && failure.code === 30002) {
        setImpact(null);
        setAttempt((count) => count + 1);
        setError("画布版本或成员范围已变化，请核对更新后的影响并重新确认。");
      } else {
        setError(failure instanceof Error ? failure.message : "归档失败，请重试。");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && close()}>
      <AlertDialogContent surface="glass" className="rounded-2xl [corner-shape:squircle]">
        <AlertDialogHeader>
          <AlertDialogTitle>归档这张画布？</AlertDialogTitle>
          <AlertDialogDescription>
            {impact
              ? `「${impact.title}」版本 ${impact.revision}。归档后，你和 ${impact.editors} 位编辑者、${impact.viewers} 位查看者都将失去访问权限。`
              : loadFailed
                ? "需要读取当前影响范围才能确认。"
                : "正在保存并读取归档影响范围…"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          {loadFailed ? (
            <Button
              onClick={() => {
                setError(null);
                setLoadFailed(false);
                setAttempt((count) => count + 1);
              }}
            >
              重新读取
            </Button>
          ) : (
            <AlertDialogAction
              variant="destructive"
              disabled={busy || !impact}
              onClick={() => void confirm()}
            >
              {busy ? "正在归档…" : "确认归档"}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
