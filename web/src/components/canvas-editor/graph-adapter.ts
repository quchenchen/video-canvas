import type { CanvasDetailDto, CanvasExportVersion, CanvasGraphDto } from "@/api/canvas/type";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import type { SaveStatus } from "@/utils/canvas/save-status";
import type { DirectorScene, Stage3DState, Stage3DStoredState } from "@/types";
import type { CollaborationGesture } from "@/utils/canvas/collaboration-session";

export type CanvasGraphAdapterIO = {
  read: () => CanvasGraphDto | null;
  render: (graph: CanvasGraphDto, committed?: () => void) => void;
  takeFinishedGestures?: () => Map<string, CollaborationGesture>;
  autoMerge?: () => Promise<CanvasVersion | null>;
  saved?: (graph: CanvasGraphDto, version: CanvasVersion) => void;
};

export type CanvasGraphPolicy = "editable" | "local-only" | "readonly";

export type CanvasGraphHistoryCommands = {
  undo: () => boolean;
  redo: () => boolean;
  historyAvailable: boolean;
};

export type CanvasGraphAdapter = {
  title?: string;
  read: () => CanvasGraphDto | null;
  render: (graph: CanvasGraphDto) => void;
  policy: CanvasGraphPolicy;
  status: SaveStatus;
  changed: () => void;
  flush: () => Promise<boolean>;
  getVersion: () => CanvasVersion;
  getExportVersion?: () => CanvasExportVersion;
  rename?: (title: string) => Promise<boolean>;
  connect?: (io: CanvasGraphAdapterIO) => void | (() => void);
  supportsLocalWrites: boolean;
  supportsLocalHistory: boolean;
  trackTaskUpdates: boolean;
  gestureVersion?: () => CanvasVersion;
  alignWhileDragging: boolean;
  virtualizeLargeGraph: boolean;
  historyCommands?: CanvasGraphHistoryCommands;
  promptEditing?: {
    subscribe: (listener: () => void) => () => void;
    read: (id: string) => string | undefined;
    write: (id: string, value: string) => void;
    begin: (id: string, value: string) => (confirmed: string) => void;
  };
  beginTextEdit?: (
    id: string,
    field: "data.prompt" | "data.text",
    value: string,
  ) => ((confirmed: string) => void) | undefined;
  /** 同时记录旧场景和新版舞台的编辑起点，确认时按实际写入字段选择。 */
  beginSceneEdit?: (
    id: string,
    value: DirectorScene | undefined,
    stage3d?: Stage3DStoredState,
  ) => ((confirmed: DirectorScene, nextStage?: Stage3DState) => void) | undefined;
  sceneEditing?: {
    subscribe: (listener: () => void) => () => void;
    pending: (id: string) => boolean;
  };
  localSync?: {
    conflict: CanvasDetailDto | null;
    dismissConflict: () => void;
    mergeVersion: (version: CanvasVersion) => void;
    hasUnsaved: () => boolean;
    saveCopy: (title: string, graph: CanvasGraphDto) => Promise<{ id: string; title: string }>;
  };
};

export function createReadOnlyGraphAdapter(
  graph: CanvasGraphDto,
  version: CanvasVersion,
): CanvasGraphAdapter {
  return {
    read: () => graph,
    render: () => {},
    policy: "readonly",
    status: "saved",
    changed: () => {},
    flush: async () => true,
    getVersion: () => version,
    supportsLocalWrites: false,
    supportsLocalHistory: false,
    trackTaskUpdates: false,
    alignWhileDragging: false,
    virtualizeLargeGraph: false,
  };
}
