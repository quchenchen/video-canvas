import { ChromePill, ChromeSegment, ChromeSeparator } from "@/components/canvas/chrome/chrome";
import type { CanvasEditorApi } from "@/components/canvas-editor/editor-api";

import { AddNodeButton } from "./add-node-button";
import { CanvasActionButton } from "./action-button";
import {
  createCanvasEditingActions,
  resolveCanvasActions,
  type CanvasAction,
} from "./canvas-actions";
import type { CanvasSession } from "./canvas-session";

export function BottomToolbar({
  orientation = "vertical",
  editor,
  session,
  taskHistoryOpen,
  extensions = [],
}: {
  orientation?: "vertical" | "horizontal";
  editor: CanvasEditorApi;
  session: Pick<CanvasSession, "state" | "commands" | "tasks">;
  taskHistoryOpen?: boolean;
  extensions?: readonly CanvasAction[];
}) {
  const vertical = orientation === "vertical";
  const side = vertical ? "right" : "top";
  const separator = vertical ? "horizontal" : "vertical";
  const { actions } = createCanvasEditingActions(session, editor, taskHistoryOpen);
  const editing = resolveCanvasActions(session.state, [...actions, ...extensions], "editing");
  return (
    <ChromePill size="lg" orientation={orientation} data-canvas-edit-toolbar={orientation}>
      {editing.map((action, index) => (
        <EditingControl
          key={action.id}
          action={action}
          previous={editing[index - 1]?.control}
          first={index === 0}
          side={side}
          separator={separator}
        />
      ))}
    </ChromePill>
  );
}

function EditingControl({
  action,
  first,
  previous,
  separator,
  side,
}: {
  action: ReturnType<typeof resolveCanvasActions>[number];
  first: boolean;
  previous: CanvasAction["control"];
  separator: "horizontal" | "vertical";
  side: "top" | "right";
}) {
  if (action.control === "add-node") {
    return (
      <AddNodeButton
        side={side}
        disabled={action.disabled}
        onAdd={action.onAdd}
        onUpload={action.onUpload}
        onOpenAssets={action.onOpenAssets}
      />
    );
  }
  if (action.control === "tools") {
    return (
      <>
        {!first && <ChromeSeparator orientation={separator} />}
        <ChromeSegment
          id="canvas-tool"
          size="lg"
          orientation={separator === "vertical" ? "horizontal" : "vertical"}
          tooltipSide={side}
          disabled={action.disabled}
          value={action.toolValue}
          onValueChange={action.onToolChange}
          items={action.toolItems}
        />
      </>
    );
  }
  if (action.control === "background") return null;
  return (
    <>
      {!first && (previous === "tools" || previous === "add-node" || action.id === "assets") && (
        <ChromeSeparator orientation={separator} className={action.className} />
      )}
      <CanvasActionButton action={action} size="lg" side={side} />
    </>
  );
}
