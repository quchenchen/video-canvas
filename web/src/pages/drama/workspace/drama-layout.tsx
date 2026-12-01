import { useReactFlow } from "@xyflow/react";
import { useCallback, useEffect, useRef, useState, createContext, useContext } from "react";
import { toast } from "sonner";

import { previewDramaLayout } from "@/api/canvas";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import { Button } from "@/components/ui/button";
import type { CanvasEdge, FlowNode } from "@/types";
import { agentPatchMerge } from "@/utils/canvas/canvas-persistence";
import { applyChanges, sameValue } from "@/utils/canvas/graph-changes";
import { dramaLayoutInput, isLooseDramaNode } from "@/utils/drama/layout";

const LayoutActions = createContext<{ run: () => void; disabled: boolean } | null>(null);

/** 在编辑器里应用一个布局事务。后台新建节点在入库时归组；这里也覆盖列表中新建的资产与提取的场次。 */
export function DramaLayout({ children }: { children: React.ReactNode }) {
  const { canvasId, nodes, readOnly } = useCanvasEditor();
  const { getNodes, setNodes } = useReactFlow<FlowNode, CanvasEdge>();
  const [busy, setBusy] = useState(false);
  const serial = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const editable = useRef(!readOnly);
  useEffect(() => {
    editable.current = !readOnly;
  }, [readOnly]);
  const run = useCallback(
    (only?: string[]) => {
      serial.current = serial.current.then(async () => {
        if (!alive.current || !editable.current) return;
        setBusy(true);
        try {
          for (let attempt = 0; attempt < 3; attempt++) {
            const snapshot = dramaLayoutInput(getNodes());
            const { changes } = await previewDramaLayout(canvasId, snapshot, only);
            if (!alive.current || !editable.current || !changes?.length) return;
            if (!sameValue(snapshot, dramaLayoutInput(getNodes()))) continue;
            setNodes((current) =>
              sameValue(snapshot, dramaLayoutInput(current))
                ? applyChanges({ nodes: current, edges: [] as CanvasEdge[] }, changes, {
                    ...agentPatchMerge,
                    guard: false,
                  }).nodes
                : current,
            );
            return;
          }
          toast.info("画布布局已变化，可再次整理");
        } catch {
          if (alive.current) toast.error("整理短剧节点失败，可再次整理");
        } finally {
          if (alive.current) setBusy(false);
        }
      });
    },
    [canvasId, getNodes, setNodes],
  );
  const seen = useRef(new Set(nodes.map((n) => n.id)));
  useEffect(() => {
    const added = nodes.filter((n) => !seen.current.has(n.id) && isLooseDramaNode(n));
    for (const node of nodes) seen.current.add(node.id);
    if (!readOnly && added.length) run(added.map((n) => n.id));
  }, [nodes, readOnly, run]);
  return (
    <LayoutActions.Provider
      value={
        readOnly ? null : { run: () => run(), disabled: busy || !nodes.some(isLooseDramaNode) }
      }
    >
      {children}
    </LayoutActions.Provider>
  );
}

/** 短剧画布共用的整理入口。 */
export function DramaLayoutButton() {
  const actions = useContext(LayoutActions);
  if (!actions) return null;
  return (
    <Button size="sm" variant="outline" disabled={actions.disabled} onClick={actions.run}>
      整理短剧节点
    </Button>
  );
}
