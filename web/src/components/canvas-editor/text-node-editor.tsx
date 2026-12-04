import { useNodesData, useReactFlow } from "@xyflow/react";

import { TextEditorDialog } from "@/components/canvas/text-editor-dialog";
import type { CanvasNode } from "@/types";
import { textEditPatch } from "@/utils/canvas/text-body";

export type TextNodeDraft = {
  id: string;
  title: string;
  text: string;
  editable: boolean;
  finish?: (text: string) => void;
};

export function TextNodeEditor({
  draft,
  editable,
  close,
}: {
  draft: TextNodeDraft;
  editable: boolean;
  close: () => void;
}) {
  const { getNode, updateNodeData } = useReactFlow<CanvasNode>();
  const node = useNodesData<CanvasNode>(draft.id);
  const canSave =
    editable && draft.editable && node?.data.kind === "script" && node.data.status !== "running";
  return (
    <TextEditorDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={node?.data.label ?? draft.title}
      text={draft.text}
      editable={canSave}
      onSave={(text) => {
        const current = getNode(draft.id);
        if (!canSave || current?.data.kind !== "script" || current.data.status === "running")
          return;
        const patch = textEditPatch(current.data, text);
        if (!patch) return;
        draft.finish?.(text);
        updateNodeData(draft.id, patch);
      }}
    />
  );
}
