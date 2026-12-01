import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";

import { ChromePill, ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { CanvasIdentity } from "./canvas-identity";
import { hasCanvasCapability, useCanvasSession } from "./canvas-session";

export type CanvasHeaderOptions = {
  leading?: ReactNode;
  back?: { to: string; label: string; tooltip?: boolean };
  syncing?: boolean;
  below?: ReactNode;
};

export function CanvasHeader({
  leading,
  back,
  syncing,
  below,
  children,
}: CanvasHeaderOptions & {
  children?: ReactNode;
}) {
  const session = useCanvasSession();
  const { state, commands } = session;
  const editable = !state.ended && hasCanvasCapability(session, "edit-graph");
  const openConflicts =
    editable && hasCanvasCapability(session, "resolve-conflicts")
      ? session.conflicts?.open
      : undefined;
  const backLink = back ? (
    <Link
      to={back.to}
      aria-label={back.label}
      className="hover:bg-chrome-hover grid size-8 shrink-0 place-items-center rounded-full"
    >
      <ArrowLeft className="size-4" />
    </Link>
  ) : null;
  const pill = (
    <div className="grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)] justify-items-start gap-2">
      <ChromePill className="pointer-events-auto min-w-0 max-w-full @max-[36rem]:contents">
        <ChromePill
          data-slot="canvas-header-title"
          className="pointer-events-auto min-w-0 max-w-full @[36rem]:contents"
        >
          {back?.tooltip && backLink ? (
            <ChromeTooltip label={back.label} side="bottom">
              {backLink}
            </ChromeTooltip>
          ) : (
            backLink
          )}
          {leading}
          <CanvasIdentity
            title={state.title}
            rename={
              !state.ended && hasCanvasCapability(session, "rename") ? commands.rename : undefined
            }
            status={editable ? state.saveStatus : undefined}
            save={() => void commands.retrySync()}
            openConflicts={openConflicts}
            syncing={syncing}
          />
        </ChromePill>
        {children && (
          <ChromePill className="pointer-events-auto min-w-0 max-w-full @[36rem]:contents">
            <div
              data-slot="canvas-header-controls"
              className="flex min-w-0 items-center gap-0.5 overflow-x-auto px-0.5 py-1 [scrollbar-width:none] [&>*]:shrink-0"
            >
              {children}
            </div>
          </ChromePill>
        )}
      </ChromePill>
    </div>
  );
  return below ? (
    <div className="grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)] justify-items-start gap-2">
      {pill}
      {below}
    </div>
  ) : (
    pill
  );
}
