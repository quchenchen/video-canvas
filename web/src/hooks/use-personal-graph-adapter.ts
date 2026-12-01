import { useCallback, useRef } from "react";
import { createCanvas } from "@/api/canvas";

import type { CanvasDetailDto, CanvasGraphDto } from "@/api/canvas/type";
import type {
  CanvasGraphAdapter,
  CanvasGraphAdapterIO,
} from "@/components/canvas-editor/graph-adapter";

import { useCanvasPersistence, type CanvasPersistenceApi } from "./use-canvas-persistence";

export function usePersonalGraphAdapter(
  canvas: CanvasDetailDto,
  readOnly: boolean,
  onSaved?: (graph: CanvasGraphDto) => void,
  api?: CanvasPersistenceApi,
): CanvasGraphAdapter {
  const connection = useRef<CanvasGraphAdapterIO | null>(null);
  const connect = useCallback((io: CanvasGraphAdapterIO) => {
    connection.current = io;
  }, []);
  const persistence = useCanvasPersistence({
    canvasId: canvas.id,
    initialVersion: canvas.version,
    readOnly,
    getGraph: () => connection.current?.read() ?? null,
    autoMerge: () => connection.current?.autoMerge?.() ?? Promise.resolve(null),
    onSaved: (graph, version) => {
      connection.current?.saved?.(graph, version);
      onSaved?.(graph);
    },
    api,
  });
  return {
    read: () => connection.current?.read() ?? canvas.graph,
    render: (graph) => connection.current?.render(graph),
    policy: readOnly ? "readonly" : "local-only",
    status: persistence.status,
    changed: persistence.changed,
    flush: persistence.flush,
    getVersion: persistence.getVersion,
    rename: persistence.rename,
    connect,
    localSync: {
      ...persistence,
      saveCopy: (title, graph) => createCanvas({ title, graph }),
    },
    supportsLocalWrites: !readOnly,
    supportsLocalHistory: !readOnly,
    trackTaskUpdates: !readOnly,
    alignWhileDragging: false,
    virtualizeLargeGraph: false,
  };
}
