import type { CanvasEditorApi } from "@/components/canvas-editor/editor-api";
import { personalCanvasLibrary } from "./canvas-library-adapter";
import { personalCanvasGeneration } from "./canvas-generation-adapter";
import { createReadOnlyGraphAdapter } from "@/components/canvas-editor/graph-adapter";
import type { CanvasDetailDto } from "@/api/canvas/type";
import {
  createCanvasCapabilities,
  type CanvasMembersAdapter,
  type CanvasSession,
  type CanvasSessionCommands,
  type CanvasSessionTermination,
  type CanvasSharingAdapter,
} from "@/components/canvas-workbench/canvas-session";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import type { CollaborationWorkbenchConnection } from "./use-canvas-collaboration";

const unavailable = () => false;
const unavailableAsync = async () => false;
const noAction = () => {};
const noActionAsync = async () => {};
const personalCanvasAgent = { prepare: async () => ({}) };

type SessionEditor = Pick<
  CanvasEditorApi,
  "graphAdapter" | "title" | "saveStatus" | "getVersion" | "saveNow" | "rename"
> & { history: Pick<CanvasEditorApi["history"], "canUndo" | "canRedo" | "undo" | "redo"> };

async function confirmedVersion(editor: SessionEditor) {
  if (!(await editor.saveNow())) throw new Error("请先保存修改并处理冲突。");
  return editor.getVersion();
}

export function createCanvasSharingAdapter(
  canvasId: string,
  members: CanvasMembersAdapter,
  version: CanvasVersion | (() => Promise<CanvasVersion>),
): CanvasSharingAdapter {
  const collaborative = typeof version === "function";
  const getVersion = typeof version === "function" ? version : async () => version;
  return {
    collaborative,
    members,
    submit: async (mode, email) => {
      if (mode === "editor" || (collaborative && mode === "view")) {
        if (!collaborative) throw new Error("请先开启实时协作。");
        return members.setRole(canvasId, email, mode === "editor" ? "editor" : "viewer");
      }
      return members.submit(canvasId, mode, email, await getVersion());
    },
    prepareTransfer: async (email) => {
      const revision = await getVersion();
      return {
        revision: collaborative ? revision : undefined,
        confirm: () => members.submit(canvasId, "transfer", email, revision),
      };
    },
  };
}

export function createTerminatedCanvasSession(
  termination: CanvasSessionTermination,
  role: CanvasSession["state"]["role"],
): CanvasSession {
  return {
    state: {
      mode: termination.mode,
      role,
      title: "",
      saveStatus: "ended",
      revision: 0,
      pendingCount: 0,
      conflictCount: 0,
      ended: true,
      termination,
      capabilities: createCanvasCapabilities([]),
    },
    commands: {
      saveNow: unavailableAsync,
      rename: unavailableAsync,
      undo: unavailable,
      redo: unavailable,
      export: noActionAsync,
      leave: noActionAsync,
      openTaskHistory: noAction,
      retrySync: unavailableAsync,
    },
    graph: {
      ...createReadOnlyGraphAdapter({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }, 0),
      status: "ended",
      read: () => null,
      flush: unavailableAsync,
    },
    dispose: noAction,
  };
}

function editableState(editor: SessionEditor) {
  return {
    title: editor.title,
    saveStatus: editor.saveStatus,
    revision: editor.getVersion(),
    canUndo: editor.history.canUndo,
    canRedo: editor.history.canRedo,
  };
}

function editableCommands(
  editor: SessionEditor,
  state: CanvasSession["state"],
  commands: Partial<CanvasSessionCommands>,
): CanvasSessionCommands {
  const allows = (capability: Parameters<typeof state.capabilities.has>[0]) =>
    !state.ended && state.capabilities.has(capability);
  return {
    saveNow: state.ended ? unavailableAsync : editor.saveNow,
    retrySync: state.ended ? unavailableAsync : (commands.retrySync ?? editor.saveNow),
    rename: allows("rename") ? editor.rename : unavailableAsync,
    undo: allows("undo") ? editor.history.undo : unavailable,
    redo: allows("redo") ? editor.history.redo : unavailable,
    export: (allows("export") && commands.export) || noActionAsync,
    leave: (allows("leave") && commands.leave) || noActionAsync,
    openTaskHistory: (allows("task-history") && commands.openTaskHistory) || noAction,
    createCanvas: allows("create-canvas") ? commands.createCanvas : undefined,
  };
}

type EditableOptions = Pick<CanvasSession, "tasks" | "dispose"> & {
  openTaskHistory: CanvasSessionCommands["openTaskHistory"];
};

export function createPersonalCanvasSession(
  editor: SessionEditor,
  {
    tasks,
    openTaskHistory,
    dispose,
    exportCanvas,
    leave,
    createCanvas,
    creatingCanvas,
    mode,
    archive,
    members,
    embedded,
  }: EditableOptions & {
    exportCanvas?: CanvasSessionCommands["export"];
    leave?: CanvasSessionCommands["leave"];
    createCanvas?: CanvasSessionCommands["createCanvas"];
    creatingCanvas?: boolean;
    mode?: CanvasSession["mode"];
    archive?: CanvasSession["archive"];
    members?: CanvasSession["members"];
    embedded?: boolean;
  },
): CanvasSession {
  const graph = editor.graphAdapter;
  const editable = graph.policy !== "readonly";
  const state = {
    ...editableState(editor),
    mode: "personal",
    role: editable ? "owner" : "viewer",
    pendingCount: Number(graph.localSync?.hasUnsaved() ?? false),
    conflictCount: Number(editor.saveStatus === "conflict"),
    ended: false,
    creatingCanvas,
    capabilities: createCanvasCapabilities([
      ...(exportCanvas ? (["export"] as const) : []),
      ...(leave ? (["leave"] as const) : []),
      ...(createCanvas && !embedded ? (["create-canvas"] as const) : []),
      ...(editable && !embedded && archive ? (["archive"] as const) : []),
      ...(editable ? (["edit-graph", "undo", "redo", "task-history"] as const) : []),
      ...(editable && !embedded ? (["rename", "generate", "open-agent", "share"] as const) : []),
    ]),
  } satisfies CanvasSession["state"];
  return {
    graph,
    state,
    commands: editableCommands(editor, state, {
      export: exportCanvas,
      leave,
      createCanvas,
      openTaskHistory,
    }),
    generation: state.capabilities.has("generate") ? personalCanvasGeneration : undefined,
    agent: state.capabilities.has("open-agent") ? personalCanvasAgent : undefined,
    prepareSharing:
      state.capabilities.has("share") && members
        ? async (id) => createCanvasSharingAdapter(id, members, await confirmedVersion(editor))
        : undefined,
    tasks: editable ? tasks : undefined,
    library: editable ? personalCanvasLibrary : undefined,
    mode: editable ? mode : undefined,
    archive: state.capabilities.has("archive") ? archive : undefined,
    members: state.capabilities.has("share") ? members : undefined,
    dispose,
  };
}

export function createCollaborationCanvasSession(
  editor: SessionEditor,
  options: EditableOptions & {
    connection: CollaborationWorkbenchConnection;
    collaboration: NonNullable<CanvasSession["collaboration"]>;
    onlineCount: number;
    adapters: Pick<
      CanvasSession,
      | "presence"
      | "comments"
      | "history"
      | "members"
      | "mode"
      | "mentions"
      | "conflicts"
      | "archive"
    >;
    commands: Pick<CanvasSessionCommands, "export" | "leave">;
  },
): CanvasSession {
  const { connection, collaboration, adapters, dispose, tasks, openTaskHistory } = options;
  const { members } = adapters;
  const { generation, library, state: connectionState, retrySync } = connection;
  const state = {
    ...editableState(editor),
    ...connectionState,
    mode: "collaboration-editor",
    onlineCount: options.onlineCount,
  } satisfies CanvasSession["state"];
  return {
    ...adapters,
    graph: editor.graphAdapter,
    generation,
    agent: state.capabilities.has("open-agent") ? connection.agent : undefined,
    prepareSharing:
      state.capabilities.has("share") && members
        ? async (id) => createCanvasSharingAdapter(id, members, () => confirmedVersion(editor))
        : undefined,
    library,
    state,
    commands: editableCommands(editor, state, { ...options.commands, retrySync, openTaskHistory }),
    tasks,
    collaboration,
    dispose,
  };
}

export function createSharedViewerSession(
  canvas: CanvasDetailDto,
  {
    viewer,
    leave,
    refresh,
    dispose,
    refreshFailed,
  }: {
    viewer: NonNullable<CanvasSession["viewer"]>;
    leave: CanvasSessionCommands["leave"];
    refresh: CanvasSessionCommands["retrySync"];
    dispose: CanvasSession["dispose"];
    refreshFailed: boolean;
  },
): CanvasSession {
  return {
    graph: createReadOnlyGraphAdapter(canvas.graph, canvas.version),
    viewer,
    state: {
      mode: "shared-viewer",
      role: "viewer",
      title: canvas.title,
      revision: canvas.version,
      saveStatus: refreshFailed ? "error" : "saved",
      pendingCount: 0,
      conflictCount: 0,
      ended: false,
      epoch: canvas.collaborationEpoch,
      capabilities: createCanvasCapabilities(
        canvas.collaborationEpoch ? ["leave", "live-watch"] : ["leave"],
      ),
    },
    commands: {
      saveNow: unavailableAsync,
      rename: unavailableAsync,
      undo: unavailable,
      redo: unavailable,
      export: noActionAsync,
      leave,
      openTaskHistory: noAction,
      retrySync: refresh,
    },
    dispose,
  };
}
