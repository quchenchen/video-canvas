import {
  addCanvasComment,
  archiveCanvas,
  checkSharedCanvasAccess,
  copyCanvasHistoricalSnapshot,
  getCanvasComments,
  getCanvasArchivePreview,
  getCanvasArchiveReceipt,
  getCanvasHistoricalSnapshot,
  getCanvasHistory,
  getCanvasMentions,
  getCollaborationModePreview,
  setCollaborationMode,
  setCollaborationMember,
  setCanvasGenerationPermission,
  setCanvasLibraryPermission,
} from "@/api/canvas/collaboration";
import { canvasSharing } from "@/api/drama/share";
import type {
  CanvasArchiveAdapter,
  CanvasCommentsAdapter,
  CanvasHistoryAdapter,
  CanvasMentionsAdapter,
  CanvasModeAdapter,
  CanvasMembersAdapter,
} from "@/components/canvas-workbench/canvas-session";
import { compareCanvasVersions, type CanvasVersion } from "@/utils/canvas/collaboration-version";
import { ApiError } from "@/utils/requests/request";

export const canvasMemberRequests: CanvasMembersAdapter = {
  members: (...args: Parameters<typeof canvasSharing.members>) => canvasSharing.members(...args),
  submit: (...args: Parameters<typeof canvasSharing.submit>) => canvasSharing.submit(...args),
  remove: (...args: Parameters<typeof canvasSharing.remove>) => canvasSharing.remove(...args),
  setRole: setCollaborationMember,
  setGeneration: setCanvasGenerationPermission,
  setLibrary: setCanvasLibraryPermission,
};

function isUncertainMutation(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

export async function leaveCanvasAccess(canvasId: string) {
  try {
    await canvasSharing.remove(canvasId, "me", true);
  } catch (error) {
    if (!isUncertainMutation(error)) throw error;
    try {
      await checkSharedCanvasAccess(canvasId);
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) return;
    }
    throw error;
  }
}

export function createCanvasArchiveAdapter(
  canvasId: string,
  finish: () => void,
  epoch?: CanvasVersion,
): CanvasArchiveAdapter {
  return {
    preview: (signal) => getCanvasArchivePreview(canvasId, signal),
    archive: async (impact) => {
      try {
        await archiveCanvas(canvasId, impact, epoch);
      } catch (error) {
        if (!isUncertainMutation(error)) throw error;
        const receipt = await getCanvasArchiveReceipt(canvasId, impact.preview).catch(() => null);
        if (!receipt?.archived) throw error;
      }
      finish();
    },
  };
}

export function createCanvasModeAdapter(canvasId: string): CanvasModeAdapter {
  return {
    preview: (active) => getCollaborationModePreview(canvasId, active),
    set: async (revision, active, preview) => {
      try {
        return await setCollaborationMode(canvasId, revision, active, preview);
      } catch (error) {
        if (!isUncertainMutation(error)) throw error;
        const current = await getCollaborationModePreview(canvasId, active).catch(() => null);
        if (
          current?.currentActive === active &&
          current.epoch !== undefined &&
          compareCanvasVersions(current.revision, revision) > 0
        )
          return { active, epoch: current.epoch, revision: current.revision };
        throw error;
      }
    },
  };
}

export function createCanvasCollaborationAdapters({
  canvasId,
  getEpoch,
}: {
  canvasId: string;
  getEpoch: () => CanvasVersion;
}): {
  comments: Omit<CanvasCommentsAdapter, "open">;
  history: Omit<CanvasHistoryAdapter, "open">;
  mentions: CanvasMentionsAdapter;
  mode: CanvasModeAdapter;
  leave: () => Promise<void>;
} {
  return {
    comments: {
      list: (nodeId, before, signal) =>
        getCanvasComments(canvasId, nodeId, getEpoch(), before, signal),
      add: (request, signal) =>
        addCanvasComment(canvasId, { ...request, epoch: getEpoch() }, signal),
    },
    history: {
      list: (before, signal) => getCanvasHistory(canvasId, getEpoch(), before, signal),
      snapshot: (revision, signal) =>
        getCanvasHistoricalSnapshot(canvasId, getEpoch(), revision, signal),
      copy: (revision, opId, signal) =>
        copyCanvasHistoricalSnapshot(canvasId, getEpoch(), revision, opId, signal),
    },
    mentions: {
      list: (after, signal) => getCanvasMentions(canvasId, getEpoch(), after, signal),
    },
    mode: createCanvasModeAdapter(canvasId),
    leave: () => leaveCanvasAccess(canvasId),
  };
}
