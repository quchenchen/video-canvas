import { MiniMap, ReactFlow, type ReactFlowProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo, type ComponentProps, type ReactNode } from "react";

import { CanvasBackgroundLayer } from "@/components/canvas/canvas-background";
import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import {
  audioIdsOfNodes,
  CanvasAudioAvailability,
  useAudioAvailability,
} from "@/hooks/use-audio-availability";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store";
import type { CanvasEdge, CanvasNode, FlowNode } from "@/types";

import { CutEditorProvider } from "./cut-editor";
import { CANVAS_MIN_ZOOM, canvasEdgeTypes, canvasNodeTypes } from "./renderers";

export function CanvasWorkspace({
  containerClassName,
  tool,
  aside,
  contentNodes,
  children,
  ...rootProps
}: ComponentProps<"div"> & {
  containerClassName?: string;
  tool?: string;
  aside?: ReactNode;
  contentNodes?: CanvasNode[];
}) {
  const audioIds = useMemo(() => audioIdsOfNodes(contentNodes ?? []), [contentNodes]);
  const unavailableAudio = useAudioAvailability(audioIds, contentNodes !== undefined);
  return (
    <CanvasAudioAvailability.Provider value={unavailableAudio}>
      <div className={cn("relative flex overflow-hidden", containerClassName ?? "h-svh w-svw")}>
        <div
          {...rootProps}
          data-tool={tool}
          data-canvas-root
          className="bg-canvas relative h-full min-w-0 flex-1 overflow-hidden"
        >
          <CutEditorProvider>{children}</CutEditorProvider>
        </div>
        {aside}
      </div>
    </CanvasAudioAvailability.Provider>
  );
}

export function CanvasFlowSurface({
  minimap,
  onMiniMapInteraction,
  children,
  ...props
}: ReactFlowProps<FlowNode, CanvasEdge> & {
  minimap: boolean;
  onMiniMapInteraction?: () => void;
}) {
  const background = useSettingsStore((state) => state.background);
  const wheelZoom = useSettingsStore((state) => state.wheelMode === "zoom");
  return (
    <ReactFlow
      {...props}
      proOptions={{ hideAttribution: true }}
      nodeTypes={canvasNodeTypes}
      edgeTypes={canvasEdgeTypes}
      defaultEdgeOptions={ANIMATED_EDGE_OPTIONS}
      minZoom={CANVAS_MIN_ZOOM}
      panOnScroll={!wheelZoom}
      zoomOnScroll={wheelZoom}
      zoomActivationKeyCode={wheelZoom ? null : ["Control", "Meta"]}
      zoomOnDoubleClick={false}
    >
      <CanvasBackgroundLayer background={background} />
      {children}
      {minimap && (
        <div
          className="contents"
          onPointerDownCapture={onMiniMapInteraction}
          onWheelCapture={onMiniMapInteraction}
        >
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            className="canvas-overlay-interactive !bottom-16 !left-[76px] overflow-hidden rounded-xl shadow-lg ring-1 ring-chrome-border"
            nodeColor="var(--muted-foreground)"
            nodeBorderRadius={12}
          />
        </div>
      )}
    </ReactFlow>
  );
}
