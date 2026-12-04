import { useCallback, useContext } from "react";
import { Position, useReactFlow } from "@xyflow/react";

import { NodeCard, NodeTextBody, type NodeCardHandle } from "@/components/canvas";
import { NODE_META } from "@/constants/canvas";
import type { CanvasNode, CanvasNodeData } from "@/types";
import { useCanvasReadOnly, useSharedCanvas } from "@/utils/canvas/read-only";

import { boundScriptDocument, OpenScriptDocument } from "@/utils/drama/script-document";
import { NodeOverlays, NodeOverlaysPresence } from "./node-overlays";
import { useNodeExtensions } from "./extensions";
import { useDragSelected } from "./overlay-gate";
import { useMultiSelected } from "./selection-toolbar";
import { ScriptDocumentSections } from "./script-document-sections";
import { NodeStatusLabel } from "./video-node";

/** 文本节点只有输出口：它是手写内容，不接上游，没有哪种节点能连进它 */
const TEXT_HANDLES: NodeCardHandle[] = [{ type: "source", position: Position.Right }];

/**
 * 文本节点：正文就是 data.text，按 Markdown 渲染，双击在弹窗里用富文本编辑。
 * 不调模型：没有提示词与参数面板，也没有输入口，选中时只浮出上方功能区；
 * 老数据里已经在跑的任务仍会回填正文，生成中锁定编辑。
 */
export function TextCanvasNode({
  id,
  data,
  selected,
}: {
  id: string;
  data: CanvasNodeData;
  selected?: boolean;
}) {
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const meta = NODE_META.get("script");
  const PlaceholderIcon = meta?.placeholderIcon;
  const KindIcon = meta?.icon;
  const status = data.status ?? "idle";
  const multiSelected = useMultiSelected();
  const dragSelected = useDragSelected(id);

  const binding = boundScriptDocument(id, data);
  const openDocument = useContext(OpenScriptDocument);
  const { openTextEditor } = useNodeExtensions();
  /** 生成中锁定：弹窗只能看，免得和即将回填的结果打架 */
  const readOnly = useCanvasReadOnly();
  const shared = useSharedCanvas();
  const editable = !binding && !readOnly && status !== "running";
  const openEditor = useCallback(() => {
    if (binding && openDocument) {
      openDocument(binding);
      return;
    }
    openTextEditor?.(id, data, editable);
  }, [binding, data, editable, id, openDocument, openTextEditor]);

  return (
    <>
      <NodeCard
        title={data.label}
        onRename={binding ? undefined : (label) => updateNodeData(id, { label })}
        icon={KindIcon ? <KindIcon /> : undefined}
        status={
          <NodeStatusLabel
            view={{
              phase: status === "running" ? "running" : status === "error" ? "failed" : "idle",
            }}
          />
        }
        handles={TEXT_HANDLES}
      >
        <NodeTextBody
          status={status}
          text={data.text}
          error={data.error}
          taskRef={data.taskId ? data.errorTaskRef : null}
          icon={PlaceholderIcon ? <PlaceholderIcon className="size-10" /> : null}
          placeholder={shared ? "暂无正文" : "双击输入文字"}
          onEdit={binding || editable || (shared && !!data.text) ? openEditor : undefined}
        />
        {binding?.sections?.length ? (
          <ScriptDocumentSections id={id} data={data} binding={binding} />
        ) : null}
        {binding && (
          <button
            type="button"
            className="nodrag nopan text-muted-foreground hover:text-foreground border-border border-t px-3 py-2 text-xs"
            onClick={openEditor}
          >
            {binding.locked || !openDocument ? "查看文稿" : "编辑文稿"}
          </button>
        )}
      </NodeCard>
      <NodeOverlaysPresence multiSelected={multiSelected}>
        {selected && !dragSelected && (
          <NodeOverlays key="overlays" id={id} data={data} onOpenText={openEditor} />
        )}
      </NodeOverlaysPresence>
    </>
  );
}
