import {
  compareCanvasVersions,
  nextCanvasVersion,
  type CanvasVersion,
} from "@/utils/canvas/collaboration-version";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { mapCanvasProject } from "@/api/canvas";
import { replayCollaboration } from "@/api/canvas/collaboration";
import type { BackendCanvasProjectDto, CanvasDetailDto } from "@/api/canvas/type";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";
import { applyCollaborationChanges } from "@/utils/canvas/collaboration-graph";
import { createCollaborationReplayBudget } from "@/utils/canvas/collaboration-replay-budget";
import { watchCanvasRoom } from "@/utils/ws/canvas-room";

import {
  DEFAULT_SHARED_REFRESH_SECONDS,
  MAX_SHARED_REFRESH_SECONDS,
} from "@/utils/canvas/shared-refresh";
import {
  createSharedViewerSession,
  createTerminatedCanvasSession,
} from "./canvas-session-factories";
import { leaveCanvasAccess } from "./use-canvas-collaboration-adapters";

const REFRESH_PREFERENCE_KEY = "canvas:shared-refresh-seconds";
const AUTO_REFRESH_PREFERENCE_KEY = "canvas:shared-auto-refresh";
const ACCESS_CHECK_INTERVAL_MS = 5000;
type SharedCanvasResponse = BackendCanvasProjectDto | { unchanged: true };

function readAutoRefresh() {
  try {
    return localStorage.getItem(AUTO_REFRESH_PREFERENCE_KEY) !== "off";
  } catch {
    return true;
  }
}

function readRefreshSeconds() {
  try {
    const seconds = Number(localStorage.getItem(REFRESH_PREFERENCE_KEY));
    if (Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_SHARED_REFRESH_SECONDS)
      return seconds;
  } catch {
    return DEFAULT_SHARED_REFRESH_SECONDS;
  }
  return DEFAULT_SHARED_REFRESH_SECONDS;
}

export function useSharedCanvasSession(id: string, onLeave: () => void) {
  const [canvas, setCanvas] = useState<CanvasDetailDto | null>(null);
  const [error, setError] = useState<"access" | "revoked" | "network" | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(readAutoRefresh);
  const [live, setLive] = useState(false);
  const [refreshSeconds, setRefreshSeconds] = useState(readRefreshSeconds);
  const current = useRef<CanvasDetailDto | null>(null);
  const hadAccess = useRef(false);
  const autoRefreshActions = useRef<{
    refresh: () => Promise<boolean>;
    dispose: () => void;
    poll: () => void;
    live: () => void;
    focus: () => void;
    access: () => void;
    cancel: () => void;
    cancelAccess: () => void;
  } | null>(null);
  const liveAvailable = !!canvas?.collaborationEpoch;
  const liveEnabled = live && liveAvailable;
  useEffect(() => {
    let pending: { controller: AbortController; automatic: boolean } | undefined;
    let accessRequest: AbortController | undefined;
    let manual: Promise<boolean> | undefined;
    let accessEnded = false;
    let catchUp = false;
    let disposed = false;
    const denyAccess = () => {
      accessEnded = true;
      catchUp = false;
      manual = undefined;
      pending?.controller.abort();
      accessRequest?.abort();
      current.current = null;
      setCanvas(null);
      setError(hadAccess.current ? "revoked" : "access");
    };
    const load = (automatic: boolean, mode: "snapshot" | "delta" = "snapshot") => {
      if (disposed || accessEnded) return Promise.resolve(false);
      pending?.controller.abort();
      const request = new AbortController();
      pending = { controller: request, automatic };
      return readSharedCanvas(id, current.current, request.signal, mode)
        .then(
          (next) => {
            if (request.signal.aborted) return false;
            setError(null);
            if (next) {
              hadAccess.current = true;
              current.current = next;
              setCanvas(next);
            }
            return true;
          },
          (failure: unknown) => {
            if (!request.signal.aborted) {
              if (isAccessDenied(failure)) denyAccess();
              else setError("network");
            }
            return false;
          },
        )
        .finally(() => {
          if (pending?.controller !== request) return;
          pending = undefined;
          if (catchUp && !accessEnded && !request.signal.aborted) {
            catchUp = false;
            void load(true, "delta");
          }
        });
    };
    void load(false);
    autoRefreshActions.current = {
      refresh: () => {
        if (disposed) return Promise.resolve(false);
        if (manual) return manual;
        accessEnded = false;
        const request = load(false).finally(() => {
          if (manual === request) manual = undefined;
        });
        manual = request;
        return request;
      },
      dispose: () => {
        disposed = true;
        catchUp = false;
        pending?.controller.abort();
        accessRequest?.abort();
      },
      poll: () => {
        if (!document.hidden && !accessEnded && !pending) load(true);
      },
      live: () => {
        if (document.hidden || disposed || accessEnded) return;
        if (pending) catchUp = true;
        else load(true, "delta");
      },
      focus: () => {
        if (!manual) void load(true);
      },
      access: () => {
        if (document.hidden || disposed || accessEnded || accessRequest) return;
        const request = new AbortController();
        accessRequest = request;
        void service
          .get(
            `/canvas/${id}/reader`,
            { access_only: true },
            {
              signal: request.signal,
              silent: true,
              timeout: ACCESS_CHECK_INTERVAL_MS,
            },
          )
          .catch((failure: unknown) => {
            if (!request.signal.aborted && isAccessDenied(failure)) denyAccess();
          })
          .finally(() => {
            if (accessRequest === request) accessRequest = undefined;
          });
      },
      cancel: () => {
        catchUp = false;
        if (!pending?.automatic) return;
        pending.controller.abort();
        pending = undefined;
      },
      cancelAccess: () => {
        accessRequest?.abort();
        accessRequest = undefined;
      },
    };
    return () => {
      autoRefreshActions.current?.dispose();
      autoRefreshActions.current = null;
    };
  }, [id]);

  useEffect(() => {
    if (!autoRefresh || liveEnabled) return;
    const focus = () => autoRefreshActions.current?.focus();
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
      autoRefreshActions.current?.cancel();
    };
  }, [autoRefresh, liveEnabled]);

  useEffect(() => {
    if (!autoRefresh || liveEnabled) return;
    const interval = window.setInterval(
      () => autoRefreshActions.current?.poll(),
      refreshSeconds * 1000,
    );
    return () => window.clearInterval(interval);
  }, [autoRefresh, liveEnabled, refreshSeconds]);

  useEffect(() => {
    if (!liveAvailable || liveEnabled) return;
    const check = () => autoRefreshActions.current?.access();
    const interval = window.setInterval(check, ACCESS_CHECK_INTERVAL_MS);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
      autoRefreshActions.current?.cancelAccess();
    };
  }, [liveAvailable, liveEnabled]);

  useEffect(() => {
    if (!liveAvailable || liveEnabled || autoRefresh) return;
    const check = () => autoRefreshActions.current?.access();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [autoRefresh, liveAvailable, liveEnabled]);

  useEffect(() => {
    if (!liveEnabled) return;
    const sync = () => autoRefreshActions.current?.live();
    const unwatch = watchCanvasRoom(id, (event) => {
      if (event.type === "canvas.collaboration" && event.data.transferPending) {
        if (event.data.epoch === current.current?.collaborationEpoch) {
          toast.warning("所有者正在尝试转移画布", {
            id: `canvas-transfer-${id}`,
            description: "转移成功后，你将失去原画布的访问权限。",
          });
        }
        return;
      }
      if (event.type === "subscribed" || event.type === "unsubscribed") sync();
      if (
        event.type === "canvas.collaboration" &&
        (!event.data.revision ||
          compareCanvasVersions(event.data.revision, current.current?.version ?? 0) > 0)
      )
        sync();
    });
    const reconcile = window.setInterval(sync, 3000);
    const renewMedia = window.setInterval(() => autoRefreshActions.current?.poll(), 10 * 60_000);
    window.addEventListener("focus", sync);
    sync();
    return () => {
      unwatch();
      window.clearInterval(reconcile);
      window.clearInterval(renewMedia);
      window.removeEventListener("focus", sync);
      autoRefreshActions.current?.cancel();
    };
  }, [id, liveEnabled]);

  const changeAutoRefresh = (enabled: boolean) => {
    setLive(false);
    setAutoRefresh(enabled);
    try {
      localStorage.setItem(AUTO_REFRESH_PREFERENCE_KEY, enabled ? "on" : "off");
    } catch {
      return;
    }
  };

  const changeRefreshInterval = (seconds: number) => {
    setRefreshSeconds(seconds);
    try {
      localStorage.setItem(REFRESH_PREFERENCE_KEY, String(seconds));
    } catch {
      return;
    }
  };

  const leaveRequest = useRef(false);
  const dispose = useCallback(() => autoRefreshActions.current?.dispose(), []);
  const leave = async () => {
    if (leaveRequest.current) return;
    leaveRequest.current = true;
    try {
      await leaveCanvasAccess(id);
      dispose();
      current.current = null;
      setCanvas(null);
      onLeave();
    } catch {
      leaveRequest.current = false;
      throw new Error("退出共享失败，请重试");
    }
  };

  const refresh = useCallback(
    () => autoRefreshActions.current?.refresh() ?? Promise.resolve(false),
    [],
  );
  const session =
    error === "revoked"
      ? createTerminatedCanvasSession({ mode: "shared-viewer", reason: "revoked" }, "viewer")
      : canvas &&
        createSharedViewerSession(canvas, {
          viewer: {
            autoRefresh,
            refreshSeconds,
            live: liveEnabled,
            setAutoRefresh: changeAutoRefresh,
            setRefreshSeconds: changeRefreshInterval,
            setLive,
          },
          refreshFailed: error === "network",
          leave,
          refresh,
          dispose,
        });
  return { session, error, refresh };
}

function isAccessDenied(failure: unknown) {
  return failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status);
}

async function readSharedCanvas(
  id: string,
  current: CanvasDetailDto | null,
  signal: AbortSignal,
  mode: "snapshot" | "delta",
) {
  if (mode === "delta" && current?.collaborationEpoch) {
    const result = await catchUpSharedCanvas(id, current, current.collaborationEpoch, signal);
    if (result !== undefined) return result;
  }
  const row = await service.get<SharedCanvasResponse>(
    `/canvas/${id}/reader`,
    current ? { revision: current.version } : undefined,
    { signal, silent: true },
  );
  return "unchanged" in row ? null : mapCanvasProject(row);
}

async function catchUpSharedCanvas(
  id: string,
  current: CanvasDetailDto,
  epoch: CanvasVersion,
  signal: AbortSignal,
) {
  let version = current.version;
  let graph = current.graph;
  const hasReplayBudget = createCollaborationReplayBudget(graph);
  try {
    for (let page = 0; page < 10; page++) {
      const reply = await replayCollaboration(id, epoch, version, signal);
      if (reply.snapshotRequired || reply.epoch !== epoch) return undefined;
      for (const event of reply.events) {
        if (event.revision !== nextCanvasVersion(version) || event.epoch !== epoch)
          return undefined;
        graph = applyCollaborationChanges(graph, event.changes ?? []);
        version = event.revision;
      }
      if (version === reply.revision) {
        const title = reply.title ?? current.title;
        return version === current.version && title === current.title
          ? null
          : { ...current, title, version, graph };
      }
      if (reply.events.length === 0 || !hasReplayBudget(reply.events)) return undefined;
    }
  } catch (failure) {
    if (!(failure instanceof ApiError) || failure.code !== 30018) throw failure;
  }
  return undefined;
}
