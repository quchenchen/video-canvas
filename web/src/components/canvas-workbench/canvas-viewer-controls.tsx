import { useState } from "react";
import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { CanvasExitDialog } from "./canvas-exit-dialog";
import { SharedRefreshControl } from "./shared-refresh-control";
import { hasCanvasCapability, useCanvasSession } from "./canvas-session";

export function CanvasViewerControls() {
  const session = useCanvasSession();
  const { viewer } = session;
  const [confirmLeave, setConfirmLeave] = useState(false);
  if (!viewer) return null;

  return (
    <>
      <span className="text-muted-foreground shrink-0 px-1 text-xs">仅可查看</span>
      <SharedRefreshControl
        enabled={viewer.autoRefresh}
        seconds={viewer.refreshSeconds}
        onEnabledChange={viewer.setAutoRefresh}
        onIntervalChange={viewer.setRefreshSeconds}
        onRefresh={session.commands.retrySync}
        live={viewer.live}
        onLiveChange={hasCanvasCapability(session, "live-watch") ? viewer.setLive : undefined}
      />
      {hasCanvasCapability(session, "leave") && (
        <CanvasExitDialog
          kind="sharing"
          open={confirmLeave}
          setOpen={setConfirmLeave}
          onConfirm={session.commands.leave}
          trigger={
            <ChromeButton className="bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive">
              退出共享
            </ChromeButton>
          }
        />
      )}
    </>
  );
}
