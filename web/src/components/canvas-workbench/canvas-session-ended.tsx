import { Link } from "react-router";
import type { CanvasSessionTermination } from "./canvas-session";

type Destination = { to: string; label: string };

export function CanvasSessionEnded({
  termination,
  back,
  reopen,
}: {
  termination: CanvasSessionTermination;
  back: Destination;
  reopen?: Destination;
}) {
  const { mode, reason } = termination;
  const message =
    reason === "ended"
      ? "当前协作会话已结束。"
      : mode === "collaboration-editor"
        ? "你已失去这张画布的协作权限。"
        : "你已失去这张画布的访问权限。";
  const linkClass = "text-sm underline underline-offset-4";
  return (
    <main
      data-canvas-session-ended={reason}
      className="grid h-svh place-content-center justify-items-center gap-3 px-4 text-center"
    >
      <p role="status">{message}</p>
      {reason === "ended" && reopen && (
        <Link className={linkClass} to={reopen.to}>
          {reopen.label}
        </Link>
      )}
      <Link className={linkClass} to={back.to}>
        {back.label}
      </Link>
    </main>
  );
}
