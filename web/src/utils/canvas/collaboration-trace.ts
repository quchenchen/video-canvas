import type { CanvasVersion } from "./collaboration-version";

type CollaborationTraceStage =
  | "notice"
  | "replay-start"
  | "replay-response"
  | "apply"
  | "publish"
  | "view-commit"
  | "view-frame"
  | "write-start"
  | "write-receipt";

type CollaborationTraceEvent = {
  canvasId: string;
  epoch: CanvasVersion;
  revision: CanvasVersion;
  opId?: string;
  stage: CollaborationTraceStage;
  time: number;
};

export function getCollaborationTrace(canvasId: string, epoch: CanvasVersion) {
  const sink = (
    globalThis as { canvasCollaborationTrace?: (event: CollaborationTraceEvent) => void }
  ).canvasCollaborationTrace;
  if (typeof sink !== "function") return undefined;
  return (stage: CollaborationTraceStage, revision: CanvasVersion, opId?: string) => {
    sink({ canvasId, epoch, revision, opId, stage, time: performance.now() });
  };
}
