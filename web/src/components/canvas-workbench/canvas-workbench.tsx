import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChromePill, ChromeZone } from "@/components/canvas/chrome/chrome";
import type { CanvasEditorApi } from "@/components/canvas-editor/editor-api";
import { useCanvasViewShortcuts } from "@/components/canvas-editor/use-canvas-view-shortcuts";
import { cn } from "@/lib/utils";

import { CanvasActionButton } from "./action-button";
import { BottomToolbar } from "./bottom-toolbar";
import { CanvasAccountToolbar } from "./canvas-account-toolbar";
import {
  createCanvasArchiveAction,
  createCanvasExportAction,
  resolveCanvasActions,
  type CanvasAction,
} from "./canvas-actions";
import { CanvasHeader, type CanvasHeaderOptions } from "./canvas-header";
import { CanvasMenu } from "./canvas-menu";
import { hasCanvasCapability, useCanvasSession } from "./canvas-session";
import { EmptyState } from "./empty-state";
import {
  CanvasDialogHost,
  type CanvasExportProgress,
  type CanvasShortcutDialogState,
  type CanvasTaskHistoryState,
} from "./canvas-dialog-host";
import { StatsBar } from "./stats-bar";
import { ViewControls } from "./view-controls";
import type { CanvasWorkbenchExtension } from "./workbench-extension";

export type CanvasWorkbenchProps = {
  minimap: boolean;
  onMinimapChange: (open: boolean) => void;
  header?: CanvasHeaderOptions;
  editor?: CanvasEditorApi;
  extensions?: readonly CanvasWorkbenchExtension[];
  reserveForPet?: boolean;
  onOpenShortcuts?: () => void;
  shortcuts?: Pick<CanvasShortcutDialogState, "open" | "onOpenChange">;
  exportProgress?: CanvasExportProgress;
  taskHistory?: Omit<CanvasTaskHistoryState, "adapter">;
  children?: ReactNode;
};

export function CanvasWorkbench({
  minimap,
  onMinimapChange,
  header,
  editor,
  extensions = [],
  reserveForPet,
  onOpenShortcuts,
  shortcuts,
  exportProgress,
  taskHistory,
  children,
}: CanvasWorkbenchProps) {
  const session = useCanvasSession();
  const disposeRef = useRef(session.dispose);
  const pendingDispose = useRef(false);
  useEffect(() => {
    disposeRef.current = session.dispose;
  }, [session.dispose]);
  useEffect(() => {
    pendingDispose.current = false;
    return () => {
      pendingDispose.current = true;
      queueMicrotask(() => {
        if (!pendingDispose.current) return;
        pendingDispose.current = false;
        disposeRef.current();
      });
    };
  }, []);
  const canEdit = hasCanvasCapability(session, "edit-graph") && !session.state.ended;
  const canGenerate = canEdit && hasCanvasCapability(session, "generate");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  useCanvasViewShortcuts({ openShortcuts: onOpenShortcuts, enabled: !editor });
  const actions = extensions.flatMap((extension) => extension.actions ?? []);
  const archive =
    !session.state.ended && hasCanvasCapability(session, "archive") ? session.archive : undefined;
  const headerActions = [
    ...actions,
    createCanvasExportAction(session, exportProgress?.open ?? false),
    ...(archive ? [createCanvasArchiveAction(() => setArchiveOpen(true))] : []),
  ];
  const menuActions = [
    ...resolveCanvasActions(session.state, headerActions, "menu"),
    ...resolveCanvasActions(session.state, headerActions, "danger"),
  ];
  const slot = (name: "header" | "utility" | "assistant" | "overlay" | "dialogs") =>
    extensions.map((extension) => <Fragment key={extension.id}>{extension[name]}</Fragment>);
  const renderActions = (placement: CanvasAction["placement"]) =>
    resolveCanvasActions(session.state, actions, placement).map((action) => (
      <CanvasActionButton key={action.id} action={action} side="bottom" />
    ));
  const utilityActions = renderActions("utility");
  const { mode, role, ended, creatingCanvas } = session.state;
  const collaborationRole =
    mode === "collaboration-editor" && (role === "owner" || role === "editor") ? role : undefined;
  const resolvedShortcuts: CanvasShortcutDialogState | undefined = shortcuts
    ? { ...shortcuts, scope: canEdit ? "editor" : "viewer", canGenerate }
    : undefined;
  return (
    <div className="contents" data-canvas-workbench={session.state.mode}>
      <div
        data-slot="canvas-workbench-top"
        className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start gap-2"
      >
        <ChromeZone
          position="top-left"
          className="@container pointer-events-none static min-w-0 flex-[1_1_8rem]"
        >
          <CanvasHeader
            {...header}
            leading={menuActions.length > 0 && <CanvasMenu actions={menuActions} />}
          >
            {slot("header")}
            {renderActions("header")}
          </CanvasHeader>
        </ChromeZone>
        <ChromeZone
          position="top-right"
          className="static ml-auto min-w-0 max-w-full flex-wrap justify-end"
        >
          <CanvasAccountToolbar
            showCredits={canGenerate}
            usageCanvasId={
              !ended && !creatingCanvas && (role === "owner" || collaborationRole)
                ? (session.collaboration?.canvasId ?? editor?.canvasId)
                : undefined
            }
            usageRoom={session.collaboration?.canvasId}
            usageCollaborationRole={collaborationRole}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenShortcuts={onOpenShortcuts}
          />
          {slot("utility")}
          {utilityActions.length > 0 && <ChromePill>{utilityActions}</ChromePill>}
        </ChromeZone>
      </div>
      {editor && canEdit && editor.nodes.length === 0 && (
        <EmptyState onAdd={editor.addAtCenter} onUpload={editor.uploadAtCenter} />
      )}
      {editor && canEdit && (
        <ChromeZone position="left-center">
          <BottomToolbar
            session={session}
            editor={editor}
            extensions={actions}
            taskHistoryOpen={taskHistory?.open}
          />
        </ChromeZone>
      )}
      <ChromeZone position="bottom-left">
        <ViewControls
          state={session.state}
          minimap={minimap}
          onMinimapChange={onMinimapChange}
          onOpenShortcuts={onOpenShortcuts}
          onLocalViewChange={session.presence?.stopFollowing}
        />
        {renderActions("view")}
      </ChromeZone>
      <ChromeZone position="bottom-right">
        {slot("assistant")}
        <div className={cn("max-md:hidden", reserveForPet && "mr-24")}>
          <StatsBar />
        </div>
      </ChromeZone>
      {children}
      {slot("overlay")}
      <CanvasDialogHost
        shortcuts={resolvedShortcuts}
        taskHistory={
          taskHistory &&
          session.tasks &&
          hasCanvasCapability(session, "task-history") &&
          !session.state.ended
            ? { ...taskHistory, adapter: session.tasks }
            : undefined
        }
        settings={{
          open: settingsOpen,
          onOpenChange: setSettingsOpen,
          modelGroups: editor?.modelGroups ?? [],
          showModelSettings: canGenerate,
          showAlignment: canEdit && session.graph.alignWhileDragging,
          showHintsSetting: canEdit,
        }}
        exportProgress={exportProgress}
        archive={
          archive && {
            adapter: archive,
            open: archiveOpen,
            onOpenChange: setArchiveOpen,
            saveNow: session.commands.saveNow,
          }
        }
      >
        {slot("dialogs")}
      </CanvasDialogHost>
    </div>
  );
}
