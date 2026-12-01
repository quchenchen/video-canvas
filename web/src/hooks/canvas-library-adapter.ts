import { addToLibrary } from "@/api/asset-library";
import { copyCanvasAssetToLibrary } from "@/api/canvas/collaboration";
import type { CanvasLibraryAdapter } from "@/components/canvas-workbench/canvas-session";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import { addNodeToLibrary, canAddToLibrary } from "@/utils/canvas/library-entry";
import { toast } from "sonner";

export const personalCanvasLibrary: CanvasLibraryAdapter = {
  async add(_nodeId, data, folderId, name) {
    await addNodeToLibrary(data, folderId, { addToLibrary }, name);
  },
};

export const COLLABORATION_LIBRARY_DISABLED_REASON = "加入资产库需所有者授权";

export async function addCollaboratorCanvasAsset(
  canvasId: string,
  epoch: CanvasVersion,
  isAllowed: () => boolean,
  flush: () => Promise<boolean>,
  ...[nodeId, data, folderId, name]: Parameters<CanvasLibraryAdapter["add"]>
) {
  const requireAccess = () => {
    if (isAllowed()) return;
    toast.error(COLLABORATION_LIBRARY_DISABLED_REASON);
    throw new Error(COLLABORATION_LIBRARY_DISABLED_REASON);
  };
  requireAccess();
  if (!canAddToLibrary(data) || !data.assetId) throw new Error("node has no library-ready asset");
  const saved = await flush();
  requireAccess();
  if (!saved) {
    const reason = "画布尚未同步，请同步后再加入资产库";
    toast.error(reason);
    throw new Error(reason);
  }
  await copyCanvasAssetToLibrary(canvasId, epoch, nodeId, data.assetId, folderId, name);
}
