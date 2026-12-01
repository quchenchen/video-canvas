import { useMemo, type ReactNode } from "react";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import { createPersonalCanvasSession } from "@/hooks/canvas-session-factories";
import { useCreatePersonalCanvas } from "@/hooks/use-create-personal-canvas";
import { useNavigate } from "react-router";
import { canvasNotice } from "@/utils/pet/notice";
import { usePersonalTaskAdapter } from "@/hooks/use-canvas-task-adapters";
import {
  canvasMemberRequests,
  createCanvasArchiveAdapter,
  createCanvasModeAdapter,
} from "@/hooks/use-canvas-collaboration-adapters";
import {
  EditableCanvasWorkbench,
  useEditableWorkbenchControls,
  type useEditableCanvasShortcuts,
} from "./editable-canvas-workbench";
import { useCanvasSharingExtension } from "./canvas-sharing-extension";

/**
 * 无限画布页面的外壳：顶栏、底部工具条、空状态、视图控件、统计条、Agent 入口、快捷键说明，
 * 以及标签页标题（带 Agent 状态）。会话包住编辑器，工作台通过 overlay 插槽渲染在画布内。
 */
export function PersonalWorkbench({
  children,
  shortcuts,
}: {
  children?: ReactNode;
  shortcuts: ReturnType<typeof useEditableCanvasShortcuts>;
}) {
  const editor = useCanvasEditor();
  const creation = useCreatePersonalCanvas(editor.saveNow);
  const navigate = useNavigate();
  const controls = useEditableWorkbenchControls(usePersonalTaskAdapter(editor.getNodes));
  const modeAdapter = useMemo(() => createCanvasModeAdapter(editor.canvasId), [editor.canvasId]);
  const archiveAdapter = useMemo(
    () =>
      createCanvasArchiveAdapter(editor.canvasId, () =>
        navigate("/canvases?scope=mine", { replace: true }),
      ),
    [editor.canvasId, navigate],
  );
  const session = createPersonalCanvasSession(editor, {
    ...creation,
    mode: modeAdapter,
    archive: archiveAdapter,
    members: canvasMemberRequests,
    tasks: controls.taskHistory.adapter,
    openTaskHistory: controls.openTaskHistory,
    exportCanvas: controls.startExport,
    leave: async () => {
      if (!(await editor.saveNow())) {
        canvasNotice("error", "还有内容没保存上，已留在当前画布", { id: "leave-save-failed" });
        return;
      }
      navigate("/");
    },
    dispose: controls.dispose,
  });
  const sharing = useCanvasSharingExtension({
    canvasId: editor.canvasId,
    session,
    transferred: () => navigate("/canvases?scope=mine", { replace: true }),
    collaborationStarted: () =>
      navigate(`/canvas/${editor.canvasId}/collaboration`, { replace: true }),
  });
  return (
    <EditableCanvasWorkbench
      session={session}
      controls={controls}
      shortcuts={shortcuts}
      extensions={[sharing]}
    >
      {children}
    </EditableCanvasWorkbench>
  );
}
