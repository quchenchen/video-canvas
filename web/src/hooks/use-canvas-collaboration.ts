import { compareCanvasVersions, type CanvasVersion } from "@/utils/canvas/collaboration-version";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  commitCollaboration,
  getCollaboration,
  renameCollaborativeCanvas,
  replayCollaboration,
  undoCollaboration,
  type CollaborationResult,
  type CollaborationRole,
} from "@/api/canvas/collaboration";
import type {
  CanvasGraphAdapter,
  CanvasGraphAdapterIO,
  CanvasGraphHistoryCommands,
} from "@/components/canvas-editor/graph-adapter";
import {
  collaborationCapabilities,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import { createCanvasSessionResources } from "./canvas-session-resources";
import {
  addCollaboratorCanvasAsset,
  COLLABORATION_LIBRARY_DISABLED_REASON,
  personalCanvasLibrary,
} from "./canvas-library-adapter";
import { createTerminatedCanvasSession } from "./canvas-session-factories";
import {
  canonicalStructuredValue,
  collaborationFieldValue,
} from "@/utils/canvas/collaboration-graph";
import { createCollaborationReplayBudget } from "@/utils/canvas/collaboration-replay-budget";
import { getCollaborationTrace } from "@/utils/canvas/collaboration-trace";
import {
  CanvasCollaborationSession,
  canvasCollaborationDraftKey,
  pruneCanvasCollaborationDrafts,
  type CollaborationTextOrigin,
} from "@/utils/canvas/collaboration-session";
import type { SaveStatus } from "@/utils/canvas/save-status";
import { ApiError } from "@/utils/requests/request";
import { getCurrentUserId } from "@/utils/storage/user-id";
import { watchCanvasRoom } from "@/utils/ws/canvas-room";

const samplingInterval = 100;
const reconcileInterval = 2000;
const replayPageBudget = 16;

export type CanvasCollaborationSnapshot = Awaited<ReturnType<typeof getCollaboration>>;

export function useCanvasCollaborationSnapshot(canvasId: string) {
  const [snapshot, setSnapshot] = useState<CanvasCollaborationSnapshot | null>(null);
  const [error, setError] = useState<"access" | "network" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void getCollaboration(canvasId, request.signal).then(
      (data) => {
        if (!request.signal.aborted) setSnapshot(data);
      },
      (failure: unknown) => {
        if (request.signal.aborted) return;
        const unavailable =
          failure instanceof ApiError && (failure.status === 404 || failure.code === 30018);
        if (unavailable) pruneCanvasCollaborationDrafts(getCurrentUserId(), canvasId);
        setError(unavailable ? "access" : "network");
      },
    );
    return () => request.abort();
  }, [canvasId, attempt]);
  const retry = () => {
    setError(null);
    setAttempt((value) => value + 1);
  };
  return { snapshot, error, retry };
}

export type CollaborationWorkbenchConnection = Pick<
  CanvasSession,
  "library" | "agent" | "dispose"
> & {
  generation: NonNullable<CanvasSession["generation"]>;
  state: Pick<
    CanvasSession["state"],
    "pendingCount" | "conflictCount" | "ended" | "capabilities"
  > & {
    role: "owner" | "editor";
    epoch: CanvasVersion;
  };
  retrySync: CanvasSession["commands"]["retrySync"];
  conflicts: Omit<NonNullable<CanvasSession["conflicts"]>, "open">;
  discardAccess: () => void;
};

function collaborationSaveStatus(session: CanvasCollaborationSession): SaveStatus {
  if (session.conflicts.length > 0) return "conflict";
  return session.unsaved || session.undoId ? "saving" : "saved";
}

/** Connects one entered canvas to its queue and authorized room. */
export function useCanvasCollaboration(snapshot: CanvasCollaborationSnapshot) {
  const { canvas, epoch } = snapshot;
  const [account] = useState(getCurrentUserId);
  const [trace] = useState(() => getCollaborationTrace(canvas.id, epoch));
  const draftKey = canvasCollaborationDraftKey(account, canvas.id, epoch);
  const initiallyCanGenerate =
    snapshot.role === "owner" || (snapshot.role === "editor" && snapshot.canGenerate === true);
  const [session] = useState(() => {
    const current = new CanvasCollaborationSession(epoch, canvas.version, canvas.graph);
    if (snapshot.role !== "viewer") {
      current.restore(draftKey);
      current.discardGeneration();
      current.store(draftKey);
    }
    return current;
  });
  const [role, setRole] = useState<CollaborationRole | null>(snapshot.role);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [title, setTitle] = useState(canvas.title);
  const confirmedTitle = useRef(canvas.title);
  const [status, setStatus] = useState(() => collaborationSaveStatus(session));
  const [conflicts, setConflicts] = useState(() => session.conflicts);
  const [pendingCount, setPendingCount] = useState(() => session.pendingCount);
  const [undoResult, setUndoResult] = useState<CollaborationResult | null>(null);
  const graphIO = useRef<CanvasGraphAdapterIO | null>(null);
  const baseline = useRef({ graph: canvas.graph, revision: canvas.version });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const replayFlight = useRef<Promise<void> | null>(null);
  const noticeRevision = useRef<CanvasVersion>(0);
  const needsSync = useRef(false);
  const textOrigins = useRef(new Map<string, CollaborationTextOrigin>());
  const [promptListeners] = useState(() => new Set<() => void>());
  const generating = useRef(new Set<string>());
  const access = useRef<CollaborationRole | null>(snapshot.role);
  const [canGenerate, setCanGenerate] = useState(initiallyCanGenerate);
  const [canCopyToLibrary, setCanCopyToLibrary] = useState(
    snapshot.role === "editor" && snapshot.canCopyToLibrary === true,
  );
  const generateAccess = useRef(canGenerate);
  const libraryAccess = useRef(canCopyToLibrary);
  const active = useRef(false);
  const requests = useRef<AbortController | null>(null);
  const renaming = useRef(false);
  const reconcileRename = useRef(false);
  const [resources] = useState(createCanvasSessionResources);

  const acceptTitle = useCallback((next: string) => {
    confirmedTitle.current = next;
    setTitle(next);
  }, []);

  const capture = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!access.current || access.current === "viewer") return;
    const graph = graphIO.current?.read();
    if (!graph) return;
    const shown = baseline.current;
    const changed = session.capture(
      shown.graph,
      graph,
      graphIO.current?.takeFinishedGestures?.(),
      textOrigins.current,
      shown.revision,
    );
    session.store(draftKey);
    setPendingCount(session.pendingCount);
    if (changed) {
      baseline.current = { graph, revision: shown.revision };
      for (const listener of promptListeners) listener();
    }
  }, [session, draftKey, promptListeners]);

  const render = useCallback(
    (events?: CollaborationResult[]) => {
      const graph = session.optimistic;
      const previous = baseline.current.graph;
      baseline.current = { graph, revision: session.revision };
      if (previous !== graph) {
        const applied = trace && events?.filter((event) => event.changes?.length);
        graphIO.current?.render(
          graph,
          applied?.length
            ? () => {
                for (const event of applied) trace?.("view-commit", event.revision, event.opId);
                requestAnimationFrame(() => {
                  for (const event of applied) trace?.("view-frame", event.revision, event.opId);
                });
              }
            : undefined,
        );
        if (applied) for (const event of applied) trace?.("publish", event.revision, event.opId);
      }
      session.store(draftKey);
      setConflicts(session.conflicts);
      setPendingCount(session.pendingCount);
      setStatus(collaborationSaveStatus(session));
      for (const listener of promptListeners) listener();
    },
    [session, draftKey, promptListeners, trace],
  );

  const updateRole = useCallback(
    (current: CollaborationRole | null, generate?: boolean, copyToLibrary?: boolean) => {
      access.current = current;
      setRole(current);
      generateAccess.current = current === "owner" || (current === "editor" && generate === true);
      setCanGenerate(generateAccess.current);
      libraryAccess.current = current === "editor" && copyToLibrary === true;
      setCanCopyToLibrary(libraryAccess.current);
      if (!generateAccess.current) session.discardGeneration();
      if (!current || current === "viewer") {
        requests.current?.abort();
        textOrigins.current.clear();
        setUndoResult(null);
        session.clear(draftKey);
        for (const listener of promptListeners) listener();
        setConflicts([]);
        setStatus("ended");
        setPendingCount(session.pendingCount);
        pruneCanvasCollaborationDrafts(account, canvas.id);
      }
    },
    [account, canvas.id, session, draftKey, promptListeners],
  );

  const sync = useCallback(
    async (signal: AbortSignal) => {
      const hasReplayBudget = createCollaborationReplayBudget(session.confirmed);
      const applied = trace ? ([] as CollaborationResult[]) : undefined;
      for (let page = 0; page < replayPageBudget; page++) {
        const after = session.revision;
        trace?.("replay-start", after);
        const replay = await replayCollaboration(canvas.id, epoch, after, signal);
        trace?.("replay-response", replay.revision);
        if (signal.aborted) return;
        capture();
        updateRole(replay.role, replay.canGenerate, replay.canCopyToLibrary);
        if (replay.role === "viewer") return;
        if (
          replay.snapshotRequired ||
          replay.events.some((event) => {
            if (!session.apply(event, "replay")) return true;
            trace?.("apply", event.revision, event.opId);
            applied?.push(event);
            return false;
          })
        )
          break;
        if (compareCanvasVersions(session.revision, replay.revision) >= 0) {
          if (replay.title !== undefined) acceptTitle(replay.title);
          render(applied);
          return;
        }
        if (session.revision === after || !hasReplayBudget(replay.events)) break;
      }
      const replacement = await getCollaboration(canvas.id, signal);
      if (signal.aborted) return;
      if (replacement.epoch !== epoch) {
        setSessionEnded(true);
        updateRole(null);
        return;
      }
      capture();
      updateRole(replacement.role, replacement.canGenerate, replacement.canCopyToLibrary);
      if (replacement.role === "viewer") return;
      session.replace(replacement.canvas.version, replacement.canvas.graph);
      acceptTitle(replacement.canvas.title);
      render();
    },
    [canvas.id, epoch, session, capture, updateRole, render, acceptTitle, trace],
  );

  const reportFailure = useCallback(
    (error: unknown) => {
      if (!active.current) return;
      if (error instanceof ApiError && error.code === 30018) {
        setSessionEnded(true);
        updateRole(null);
      } else if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403 || error.status === 404)
      )
        updateRole(null);
      else setStatus("error");
    },
    [updateRole],
  );

  const synchronize = useCallback(
    (signal: AbortSignal, force = false): Promise<void> => {
      needsSync.current ||= force;
      if (replayFlight.current) return replayFlight.current;
      const work = Promise.resolve()
        .then(async () => {
          while (
            !signal.aborted &&
            (needsSync.current ||
              compareCanvasVersions(noticeRevision.current, session.revision) > 0)
          ) {
            needsSync.current = false;
            noticeRevision.current = 0;
            await sync(signal);
          }
        })
        .finally(() => {
          if (replayFlight.current === work) replayFlight.current = null;
        });
      replayFlight.current = work;
      return work;
    },
    [session, sync],
  );

  const synchronizeReceipt = useCallback(
    async (signal: AbortSignal, revision: CanvasVersion) => {
      await synchronize(signal, !replayFlight.current);
      if (!signal.aborted && compareCanvasVersions(session.revision, revision) < 0)
        await synchronize(signal, true);
    },
    [session, synchronize],
  );

  const flush = useCallback(
    (catchUp = false): Promise<boolean> => {
      const signal = requests.current?.signal;
      if (!signal || signal.aborted) return Promise.resolve(false);
      needsSync.current ||= catchUp;
      capture();
      if (inFlight.current) return inFlight.current;
      const work = async () => {
        let sent = 0;
        while (!signal.aborted && access.current && access.current !== "viewer") {
          if (needsSync.current || replayFlight.current) {
            await synchronize(signal);
            continue;
          }
          if (sent >= 32) break;
          const pending = session.next();
          const undoId = !pending && !session.unsaved ? session.undoId : null;
          if (!pending && !undoId) break;
          session.store(draftKey);
          trace?.("write-start", session.revision, pending?.opId ?? undoId ?? undefined);
          const request = pending
            ? commitCollaboration(canvas.id, pending, signal)
            : undoCollaboration(canvas.id, epoch, undoId!, session.redoPending, signal);
          const result = await request.catch(async (error: unknown) => {
            if (signal.aborted) return null;
            if (
              pending &&
              error instanceof ApiError &&
              error.status === 400 &&
              error.code === 10001
            )
              return "rejected" as const;
            if (error instanceof ApiError && error.status === 404)
              await synchronize(signal, !replayFlight.current);
            if (access.current === "viewer" || !access.current) return null;
            throw error;
          });
          sent++;
          if (!result) return false;
          if (signal.aborted) return false;
          if (undoId && session.undoId !== undoId) return false;
          capture();
          if (result === "rejected") {
            if (pending) session.reject(pending.opId);
            render();
            continue;
          }
          trace?.("write-receipt", result.revision, result.opId);
          if (!session.apply(result)) {
            await synchronizeReceipt(signal, result.revision);
            if (signal.aborted || (undoId && session.undoId !== undoId) || !session.apply(result))
              return false;
          }
          if (undoId) {
            session.finishUndo();
            setUndoResult(result);
          }
          render();
        }
        return (
          !signal.aborted &&
          !!access.current &&
          access.current !== "viewer" &&
          !session.unsaved &&
          !session.undoId
        );
      };
      const pending = work()
        .catch((error: unknown) => {
          if (!signal.aborted) {
            needsSync.current = true;
            reportFailure(error);
          }
          return false;
        })
        .finally(() => {
          if (inFlight.current === pending) inFlight.current = null;
        });
      inFlight.current = pending;
      return pending;
    },
    [
      canvas.id,
      epoch,
      session,
      draftKey,
      capture,
      synchronize,
      synchronizeReceipt,
      render,
      reportFailure,
      trace,
    ],
  );

  const rename = useCallback(
    async (next: string) => {
      const signal = requests.current?.signal;
      if (!signal || signal.aborted || access.current !== "owner" || renaming.current) return false;
      renaming.current = true;
      try {
        if (
          !(await flush(reconcileRename.current)) ||
          !active.current ||
          access.current !== "owner"
        )
          return false;
        reconcileRename.current = false;
        if (confirmedTitle.current === next) return true;
        const revision = session.revision;
        try {
          await renameCollaborativeCanvas(canvas.id, epoch, revision, next, signal);
        } catch (error) {
          if (signal.aborted) return false;
          const uncertain =
            !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
          if (
            uncertain ||
            (error instanceof ApiError && error.status === 409 && error.code !== 30018)
          ) {
            reconcileRename.current = !(await flush(true));
            return (
              active.current &&
              access.current === "owner" &&
              compareCanvasVersions(session.revision, revision) > 0 &&
              confirmedTitle.current === next
            );
          }
          reportFailure(error);
          return false;
        }
        if (signal.aborted) return false;
        reconcileRename.current = !(await flush(true));
        return active.current && access.current === "owner";
      } finally {
        renaming.current = false;
      }
    },
    [canvas.id, epoch, flush, session, reportFailure],
  );

  const changed = useCallback(() => {
    if (!access.current || access.current === "viewer") return;
    if (textOrigins.current.size) {
      void flush();
      return;
    }
    if (timer.current !== null) return;
    setStatus("saving");
    timer.current = setTimeout(() => void flush(), samplingInterval);
  }, [flush]);

  const promptEditing = useMemo<NonNullable<CanvasGraphAdapter["promptEditing"]>>(() => {
    const begin = (id: string, value: string) => {
      const revision = session.revision;
      return (confirmed: string) => {
        if (!active.current || !access.current || access.current === "viewer") return;
        if (session.promptValue(id) === undefined) capture();
        if (!session.stagePrompt(id, confirmed, revision, value)) return;
        session.store(draftKey);
        setPendingCount(session.pendingCount);
        setConflicts(session.conflicts);
        for (const listener of promptListeners) listener();
        changed();
      };
    };
    return {
      subscribe: (listener) => {
        promptListeners.add(listener);
        return () => promptListeners.delete(listener);
      },
      read: (id) => session.promptValue(id),
      write: (id, value) => begin(id, session.promptValue(id) ?? "")(value),
      begin,
    };
  }, [capture, changed, draftKey, promptListeners, session]);

  useEffect(() => {
    pruneCanvasCollaborationDrafts(
      account,
      canvas.id,
      snapshot.role === "viewer" ? undefined : epoch,
    );
  }, [account, canvas.id, epoch, snapshot.role]);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    requests.current = controller;
    const reconcile = () => {
      if (access.current && document.visibilityState === "visible") void flush(true);
    };
    const unwatch = watchCanvasRoom(canvas.id, (event) => {
      if (
        event.type === "canvas.collaboration" &&
        event.data.epoch === epoch &&
        event.data.revision !== undefined
      )
        trace?.("notice", event.data.revision);
      if (event.type === "canvas.collaboration" && event.data.transferPending) {
        if (access.current === "editor" && event.data.epoch === epoch) {
          toast.warning("所有者正在尝试转移画布", {
            id: `canvas-transfer-${canvas.id}`,
            description: "转移成功后，你将失去原画布的访问权限。",
          });
        }
        return;
      }
      if (
        event.type === "canvas.collaboration" &&
        event.data.epoch === epoch &&
        compareCanvasVersions(event.data.revision ?? 0, 0) > 0 &&
        compareCanvasVersions(event.data.revision ?? 0, session.revision) <= 0
      )
        return;
      if (
        event.type !== "canvas.presence" &&
        event.type !== "canvas.generation_progress" &&
        event.type !== "canvas.tasks_changed"
      ) {
        const revision =
          event.type === "canvas.collaboration" && event.data.epoch === epoch
            ? event.data.revision
            : undefined;
        if (revision !== undefined && compareCanvasVersions(revision, noticeRevision.current) > 0)
          noticeRevision.current = revision;
        void synchronize(controller.signal, revision === undefined).then(
          () => {
            if (session.unsaved && !inFlight.current && !controller.signal.aborted) void flush();
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            needsSync.current = true;
            reportFailure(error);
          },
        );
      }
    });
    const interval = setInterval(reconcile, reconcileInterval);
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("online", reconcile);
    window.addEventListener("pagehide", capture);
    if (session.unsaved || session.undoId) void flush(true);
    return resources.own(() => {
      capture();
      active.current = false;
      controller.abort();
      inFlight.current = null;
      replayFlight.current = null;
      noticeRevision.current = 0;
      unwatch();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("online", reconcile);
      window.removeEventListener("pagehide", capture);
    });
  }, [canvas.id, epoch, session, capture, flush, resources, trace, synchronize, reportFailure]);

  const connect = useCallback(
    (io: CanvasGraphAdapterIO) => {
      graphIO.current = io;
      if (session.unsaved) render();
      return () => {
        capture();
        if (graphIO.current === io) graphIO.current = null;
      };
    },
    [session, render, capture],
  );
  const getVersion = useCallback(() => baseline.current.revision, []);
  const beginFieldEdit = useCallback(
    (id: string, field: CollaborationTextOrigin["field"], value: unknown) => {
      if (!access.current || access.current === "viewer") return;
      const origin = { field, revision: baseline.current.revision, value };
      return (confirmed: unknown) => {
        if (!active.current || !access.current || access.current === "viewer") return;
        const node = baseline.current.graph.nodes.find((current) => current.id === id);
        if (
          !node ||
          JSON.stringify(collaborationFieldValue(node, field)) === JSON.stringify(confirmed)
        )
          return;
        textOrigins.current.set(id, { ...origin, confirmed });
      };
    },
    [],
  );
  const beginSceneEdit = useCallback<NonNullable<CanvasGraphAdapter["beginSceneEdit"]>>(
    (id, value, stage3d) => {
      const legacy = beginFieldEdit(id, "data.scene", canonicalStructuredValue(value));
      const stage = beginFieldEdit(id, "data.stage3d", canonicalStructuredValue(stage3d ?? null));
      if (!legacy || !stage) return;
      return (confirmed, nextStage) => {
        if (nextStage) stage(canonicalStructuredValue(nextStage));
        else legacy(canonicalStructuredValue(confirmed));
      };
    },
    [beginFieldEdit],
  );
  const sceneEditing = useMemo<CanvasGraphAdapter["sceneEditing"]>(
    () => ({
      subscribe: (listener) => {
        promptListeners.add(listener);
        return () => {
          promptListeners.delete(listener);
        };
      },
      pending: (id) =>
        session.hasPendingField(id, "data.scene") || session.hasPendingField(id, "data.stage3d"),
    }),
    [promptListeners, session],
  );
  const confirmGeneration = useCallback(
    async (id: string, model: string, input: Record<string, unknown>) => {
      const signal = requests.current?.signal;
      if (!signal || signal.aborted || !generateAccess.current || generating.current.has(id))
        return null;
      capture();
      const inputs = session.generationInputsSignature(id);
      if (inputs === null) return null;
      const valid = () =>
        !signal.aborted &&
        active.current &&
        generateAccess.current &&
        session.generationInputsSignature(id) === inputs;
      const ready = () => valid() && !needsSync.current && !session.hasPendingGenerationInputs(id);
      generating.current.add(id);
      try {
        if (session.hasPendingGenerationInputs(id)) {
          let check = () => {};
          const progress = new Promise<void>((resolve) => {
            check = () => {
              if (!valid() || !session.hasPendingGenerationInputs(id)) resolve();
            };
            promptListeners.add(check);
            signal.addEventListener("abort", check);
          });
          try {
            await Promise.race([flush(), progress]);
          } finally {
            promptListeners.delete(check);
            signal.removeEventListener("abort", check);
          }
        } else if (session.unsaved) void flush();
        if (needsSync.current || replayFlight.current) await synchronize(signal);
        if (!ready() || !session.confirmed.nodes.some((node) => node.id === id)) return null;
        const batch = session.createGenerationBatch(id, model, input);
        trace?.("write-start", batch.baseRevision, batch.opId);
        const result = await commitCollaboration(canvas.id, batch, signal).catch(
          async (error: unknown) => {
            if (signal.aborted) return null;
            if (error instanceof ApiError && error.status === 404) {
              await synchronize(signal, !replayFlight.current);
              return null;
            }
            if (error instanceof ApiError && error.status > 0 && error.status < 500) throw error;
            await synchronize(signal, !replayFlight.current);
            if (!ready()) return null;
            return commitCollaboration(canvas.id, batch, signal);
          },
        );
        if (!result || signal.aborted) return null;
        trace?.("write-receipt", result.revision, result.opId);
        capture();
        if (!session.apply(result)) {
          await synchronizeReceipt(signal, result.revision);
          if (signal.aborted || !session.apply(result)) return null;
        }
        render();
        if (replayFlight.current) await replayFlight.current;
        return ready() && !result.conflicts?.length ? result.revision : null;
      } catch (error) {
        if (!signal.aborted) reportFailure(error);
        return null;
      } finally {
        generating.current.delete(id);
      }
    },
    [
      canvas.id,
      capture,
      flush,
      promptListeners,
      session,
      synchronize,
      synchronizeReceipt,
      trace,
      render,
      reportFailure,
    ],
  );
  const requestHistory = useCallback(
    (redo: boolean) => {
      if (
        !access.current ||
        access.current === "viewer" ||
        session.conflicts.length > 0 ||
        session.undoId
      )
        return false;
      session.startUndo(redo);
      setPendingCount(session.pendingCount);
      session.store(draftKey);
      setStatus("saving");
      setUndoResult(null);
      void flush(true);
      return true;
    },
    [draftKey, flush, session],
  );
  const undo = useCallback(() => requestHistory(false), [requestHistory]);
  const redo = useCallback(() => requestHistory(true), [requestHistory]);
  const retrySync = useCallback(() => flush(true), [flush]);
  const resolve = (id: string, applyDraft: boolean, reviewRevision?: CanvasVersion) => {
    capture();
    if (!session.resolve(id, applyDraft, reviewRevision)) {
      toast.info("画布已更新，请重新比较草稿");
    }
    render();
    void flush();
  };

  const historyCommands: CanvasGraphHistoryCommands = {
    undo,
    redo,
    historyAvailable: conflicts.length === 0 && !session.undoId,
  };
  const generation = useMemo<NonNullable<CanvasSession["generation"]>>(
    () => ({
      epoch,
      prepare: async (id, model, input) => {
        const revision = await confirmGeneration(id, model, input);
        return revision === null ? null : { collaboration: { epoch, revision } };
      },
    }),
    [confirmGeneration, epoch],
  );
  const agent = useMemo<CanvasSession["agent"]>(
    () => ({
      prepare: async () =>
        generateAccess.current && (await flush()) && generateAccess.current
          ? { collaboration_epoch: epoch }
          : null,
    }),
    [epoch, flush],
  );
  const library = useMemo<CanvasSession["library"]>(
    () =>
      role === "editor"
        ? {
            disabledReason: canCopyToLibrary ? undefined : COLLABORATION_LIBRARY_DISABLED_REASON,
            add: (...args) =>
              addCollaboratorCanvasAsset(
                canvas.id,
                epoch,
                () => active.current && libraryAccess.current,
                flush,
                ...args,
              ),
          }
        : personalCanvasLibrary,
    [canCopyToLibrary, canvas.id, epoch, flush, role],
  );
  const graph: CanvasGraphAdapter & {
    connect: typeof connect;
    title: string;
    historyCommands: CanvasGraphHistoryCommands;
  } = {
    title,
    read: () => session.optimistic,
    render: (nextGraph) => graphIO.current?.render(nextGraph),
    policy: role && role !== "viewer" ? "editable" : "readonly",
    status,
    changed,
    flush,
    getVersion,
    getExportVersion: () => ({ epoch, revision: getVersion() }),
    rename,
    beginTextEdit: beginFieldEdit,
    beginSceneEdit,
    sceneEditing,
    promptEditing,
    connect,
    supportsLocalWrites: false,
    supportsLocalHistory: false,
    trackTaskUpdates: false,
    gestureVersion: getVersion,
    alignWhileDragging: true,
    virtualizeLargeGraph: true,
    historyCommands,
  };
  const discardAccess = useCallback(() => updateRole(null), [updateRole]);
  const dismissUndo = () => setUndoResult(null);
  const workbench: CollaborationWorkbenchConnection | null =
    role && role !== "viewer"
      ? {
          state: {
            role,
            epoch,
            pendingCount,
            conflictCount: conflicts.length,
            ended: sessionEnded,
            capabilities: collaborationCapabilities(role, canGenerate, canCopyToLibrary),
          },
          generation,
          agent,
          library,
          retrySync,
          conflicts: { drafts: session.reviewConflicts, resolve, undoResult, dismissUndo },
          discardAccess,
          dispose: resources.dispose,
        }
      : null;
  return {
    role,
    sessionEnded,
    terminalSession: role
      ? null
      : createTerminatedCanvasSession(
          { mode: "collaboration-editor", reason: sessionEnded ? "ended" : "revoked" },
          snapshot.role,
        ),
    canGenerate,
    canCopyToLibrary,
    workbench,
    rename,
    retrySync,
    discardAccess,
    graph,
    confirmGeneration,
    pendingCount,
    conflicts,
    undoResult,
    dismissUndo,
    resolve,
  };
}
