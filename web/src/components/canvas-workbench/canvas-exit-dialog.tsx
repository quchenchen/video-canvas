import { useRef, useState, type ReactElement } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/admin-ui/alert-dialog";

const exitCopy = {
  collaboration: {
    title: "退出这张画布的协作？",
    description:
      "退出后，你将失去编辑和查看权限，画布也会从「共享给我」移除。已同步的修改会保留，未同步的本地草稿会清除。需要再次加入时，请联系所有者重新邀请。",
    confirm: "确认退出协作",
    busy: "正在处理…",
  },
  sharing: {
    title: "退出这张画布的共享？",
    description:
      "退出后，这张画布将从你的「共享给我」列表中移除，你也将失去查看权限。原画布会保留在分享者的作品中。如需再次查看，请联系分享者重新共享。",
    confirm: "确认退出共享",
    busy: "正在退出…",
  },
};

export function CanvasExitDialog({
  kind,
  open,
  setOpen,
  onConfirm,
  trigger,
}: {
  kind: keyof typeof exitCopy;
  open: boolean;
  setOpen: (open: boolean) => void;
  onConfirm: () => Promise<void>;
  trigger?: ReactElement;
}) {
  const copy = exitCopy[kind];
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作未完成");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending.current) {
          setError(null);
          setOpen(next);
        }
      }}
    >
      {trigger && <AlertDialogTrigger render={trigger} />}
      <AlertDialogContent surface="glass" className="rounded-2xl [corner-shape:squircle]">
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {busy ? copy.busy : copy.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
