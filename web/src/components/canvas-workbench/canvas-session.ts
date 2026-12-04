import { createContext, createElement, useContext, type ReactNode } from "react";
import type { CanvasGraphAdapter } from "@/components/canvas-editor/graph-adapter";
import type { CanvasNodeData } from "@/types";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import type { SaveStatus } from "@/utils/canvas/save-status";
import type { CanvasRoomPresence } from "@/utils/ws/canvas-presence";
import type { CanvasTasksAdapter } from "./task-history";
import type {
  CanvasComment,
  CanvasCommentRequest,
  CanvasHistoryEntry,
  CanvasMention,
  CollaborationResult,
} from "@/api/canvas/collaboration";
import type {
  CanvasArchivePreviewDto,
  CanvasDetailDto,
  CanvasModePreviewDto,
} from "@/api/canvas/type";
import type { ConflictReview } from "@/utils/canvas/collaboration-session";
import type { SharingMode, Viewer } from "@/api/drama/share";

export type CanvasPresenceAdapter = CanvasRoomPresence;
export type CanvasGenerationRequestContext = {
  /** 服务端已经确认的协作输入版本，个人生成不需要该字段。 */
  collaboration?: { epoch: CanvasVersion; revision: CanvasVersion };
};

export type CanvasGenerationAdapter = {
  /** 协作任务的推送作用域。 */
  epoch?: CanvasVersion;
  /** 返回可提交的版本条件，无法确认时返回 null。 */
  prepare: (
    id: string,
    model: string,
    input: Record<string, unknown>,
  ) => Promise<CanvasGenerationRequestContext | null>;
};

export type CanvasAgentAdapter = {
  /** 发出消息前确认当前会话仍有效。 */
  prepare: () => Promise<{ collaboration_epoch?: CanvasVersion } | null>;
};

export type CanvasSharingAdapter = {
  collaborative: boolean;
  members: Omit<CanvasMembersAdapter, "submit">;
  submit: (mode: "view" | "editor" | "copy", email: string) => Promise<void>;
  prepareTransfer: (email: string) => Promise<{
    revision?: CanvasVersion;
    confirm: () => Promise<void>;
  }>;
};

export type CanvasLibraryAdapter = {
  /** 当前无法加入资产库时，入口显示的原因。 */
  disabledReason?: string;
  /** 将节点素材加入调用者的资产库。 */
  add: (
    nodeId: string,
    data: CanvasNodeData,
    folderId: string | null,
    name?: string,
  ) => Promise<void>;
};

export type CanvasCommentsAdapter = {
  open: (nodeId: string) => void;
  list: (
    nodeId: string,
    before?: string,
    signal?: AbortSignal,
  ) => Promise<{
    comments: CanvasComment[];
    members: string[];
    usernames?: Record<string, string>;
    before?: string;
  }>;
  add: (
    request: Omit<CanvasCommentRequest, "epoch">,
    signal?: AbortSignal,
  ) => Promise<CanvasComment>;
};
export type CanvasHistoryAdapter = {
  open: () => void;
  list: (
    before?: CanvasVersion,
    signal?: AbortSignal,
  ) => Promise<{ entries: CanvasHistoryEntry[]; before?: CanvasVersion }>;
  snapshot: (revision: CanvasVersion, signal?: AbortSignal) => Promise<CanvasDetailDto>;
  copy: (
    revision: CanvasVersion,
    opId: string,
    signal?: AbortSignal,
  ) => Promise<{ id: string | number }>;
};
export type CanvasMembersAdapter = {
  members: (id: string) => Promise<Viewer[]>;
  submit: (id: string, mode: SharingMode, email: string, revision?: CanvasVersion) => Promise<void>;
  remove: (id: string, member: string) => Promise<void>;
  setRole: (id: string, email: string, role: "editor" | "viewer") => Promise<void>;
  setGeneration: (id: string, member: string, allowed: boolean) => Promise<void>;
  setLibrary: (id: string, member: string, allowed: boolean) => Promise<void>;
};
export type CanvasConflictAdapter = {
  open: () => void;
  drafts: readonly ConflictReview[];
  resolve: (opId: string, keepDraft: boolean, reviewRevision?: CanvasVersion) => void;
  undoResult: CollaborationResult | null;
  dismissUndo: () => void;
};
export type CanvasModeAdapter = {
  preview: (active: boolean) => Promise<CanvasModePreviewDto>;
  set: (
    revision: CanvasVersion,
    active: boolean,
    preview: string,
  ) => Promise<{ active: boolean; epoch: CanvasVersion; revision: CanvasVersion }>;
};
export type CanvasArchiveAdapter = {
  preview: (signal?: AbortSignal) => Promise<CanvasArchivePreviewDto>;
  archive: (impact: CanvasArchivePreviewDto) => Promise<void>;
};
export type CanvasMentionsAdapter = {
  list: (after?: string, signal?: AbortSignal) => Promise<{ items: CanvasMention[] }>;
};

export type CanvasViewerAdapter = {
  autoRefresh: boolean;
  refreshSeconds: number;
  live: boolean;
  setAutoRefresh: (enabled: boolean) => void;
  setRefreshSeconds: (seconds: number) => void;
  setLive: (enabled: boolean) => void;
};

export type CanvasCollaborationSurface = {
  canvasId: string;
  epoch: CanvasVersion;
  locateNode: (nodeId: string) => boolean;
  hasNode: (nodeId: string) => boolean;
  finishRetirement: () => void;
  openCopy?: (canvasId: string) => void;
};

export type CanvasSessionMode = "personal" | "collaboration-editor" | "shared-viewer";
export type CanvasRole = "owner" | "editor" | "viewer";
export type CanvasSessionTermination =
  | { mode: "collaboration-editor"; reason: "ended" | "revoked" }
  | { mode: "shared-viewer"; reason: "revoked" };

export type CanvasCapability =
  | "edit-graph"
  | "create-canvas"
  | "rename"
  | "generate"
  | "copy-to-library"
  | "open-agent"
  | "export"
  | "share"
  | "manage-members"
  | "comment"
  | "history"
  | "preview-history"
  | "resolve-conflicts"
  | "undo"
  | "redo"
  | "task-history"
  | "presence"
  | "follow"
  | "live-watch"
  | "leave"
  | "archive"
  | "retire-collaboration";

export type CanvasSessionState = {
  mode: CanvasSessionMode;
  role: CanvasRole;
  title: string;
  saveStatus: SaveStatus;
  revision: CanvasVersion;
  epoch?: CanvasVersion;
  pendingCount: number;
  conflictCount: number;
  onlineCount?: number;
  ended: boolean;
  creatingCanvas?: boolean;
  termination?: CanvasSessionTermination;
  capabilities: ReadonlySet<CanvasCapability>;
  canUndo?: boolean;
  canRedo?: boolean;
};

export type CanvasSessionCommands = {
  saveNow: () => Promise<boolean>;
  rename: (title: string) => Promise<boolean>;
  undo: () => boolean;
  redo: () => boolean;
  export: () => Promise<void>;
  leave: () => Promise<void>;
  openTaskHistory: () => void;
  retrySync: () => Promise<boolean>;
  createCanvas?: () => Promise<void>;
};

export type CanvasSession = {
  state: CanvasSessionState;
  commands: CanvasSessionCommands;
  graph: CanvasGraphAdapter;
  generation?: CanvasGenerationAdapter;
  agent?: CanvasAgentAdapter;
  prepareSharing?: (canvasId: string) => Promise<CanvasSharingAdapter>;
  library?: CanvasLibraryAdapter;
  presence?: CanvasPresenceAdapter;
  viewer?: CanvasViewerAdapter;
  comments?: CanvasCommentsAdapter;
  history?: CanvasHistoryAdapter;
  members?: CanvasMembersAdapter;
  conflicts?: CanvasConflictAdapter;
  mode?: CanvasModeAdapter;
  archive?: CanvasArchiveAdapter;
  mentions?: CanvasMentionsAdapter;
  tasks?: CanvasTasksAdapter;
  collaboration?: CanvasCollaborationSurface;
  dispose: () => void;
};

const CanvasSessionContext = createContext<CanvasSession | null>(null);
type CanvasSessionRegistration = (session: CanvasSession | null) => void;
const CanvasSessionRegistrationContext = createContext<CanvasSessionRegistration>(() => {});

export function CanvasSessionProvider({
  value,
  children,
}: {
  value: CanvasSession;
  children: ReactNode;
}) {
  return createElement(CanvasSessionContext.Provider, { value }, children);
}

export const CanvasSessionRegistrationProvider = CanvasSessionRegistrationContext.Provider;

export function useRegisterCanvasSession() {
  return useContext(CanvasSessionRegistrationContext);
}

export function useCanvasSession() {
  const session = useContext(CanvasSessionContext);
  if (!session) throw new Error("useCanvasSession requires CanvasSessionProvider");
  return session;
}

export function useOptionalCanvasSession() {
  return useContext(CanvasSessionContext);
}

export function hasCanvasCapability(session: CanvasSession, capability: CanvasCapability) {
  return session.state.capabilities.has(capability);
}

export function createCanvasCapabilities(
  capabilities: Iterable<CanvasCapability>,
): ReadonlySet<CanvasCapability> {
  return new Set(capabilities);
}

/** 编辑成员的工作台权限由角色和独立授权共同决定。 */
export function collaborationCapabilities(
  role: "owner" | "editor",
  canGenerate: boolean,
  canCopyToLibrary: boolean,
): ReadonlySet<CanvasCapability> {
  const capabilities = new Set<CanvasCapability>([
    "edit-graph",
    "undo",
    "redo",
    "comment",
    "history",
    "resolve-conflicts",
    "presence",
    "follow",
    "task-history",
  ]);
  if (canGenerate) {
    capabilities.add("generate");
    capabilities.add("open-agent");
  }
  if (canCopyToLibrary) capabilities.add("copy-to-library");
  if (role === "owner") {
    for (const capability of [
      "rename",
      "export",
      "share",
      "manage-members",
      "preview-history",
      "retire-collaboration",
      "archive",
    ] as const) {
      capabilities.add(capability);
    }
  } else {
    capabilities.add("leave");
  }
  return capabilities;
}
