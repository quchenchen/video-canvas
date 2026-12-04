import { useCallback, useEffect, useRef, useState } from "react";

import { getProjectCreditUsage } from "@/api/project-credit-usage";
import type {
  CanvasCreditView,
  ProjectCreditScope,
  ProjectCreditUsage,
} from "@/api/project-credit-usage/type";
import { useCreditsStore } from "@/store/credits";
import { useDramaJobsStore } from "@/store/drama";
import { subscribeDramaChanges } from "@/utils/drama/episode-events";
import { ApiError } from "@/utils/requests/request";
import { watchCanvasRoom } from "@/utils/ws/canvas-room";

const SETTLE_DELAY_MS = 250;
const RECONCILE_MS = 30_000;

/** 订阅现有结算信号，前台定时对账补齐断线期间或协作成员的消费。 */
export function useProjectCreditUsage(
  scope: ProjectCreditScope,
  projectId: string,
  room?: string,
  view?: CanvasCreditView,
) {
  const [results, setResults] = useState<Partial<Record<CanvasCreditView, ProjectCreditUsage>>>({});
  const [failedView, setFailedView] = useState<CanvasCreditView | null>(null);
  const [denied, setDenied] = useState(false);
  const key = view ?? "canvas";
  const active = useRef<AbortController | null>(null);
  const queued = useRef(false);

  const refresh = useCallback(
    function refreshUsage() {
      if (active.current) {
        queued.current = true;
        return;
      }
      const request = new AbortController();
      active.current = request;
      void getProjectCreditUsage(scope, projectId, request.signal, view)
        .then((result) => {
          if (request.signal.aborted) return;
          setResults((previous) => ({ ...previous, [key]: result }));
          setFailedView(null);
          setDenied(false);
        })
        .catch((error: unknown) => {
          if (request.signal.aborted) return;
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
            setResults({});
            setFailedView(null);
            setDenied(true);
            return;
          }
          setFailedView(key);
        })
        .finally(() => {
          if (active.current !== request) return;
          active.current = null;
          if (queued.current) {
            queued.current = false;
            refreshUsage();
          }
        });
    },
    [scope, projectId, view, key],
  );

  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refreshVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const schedule = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        refreshVisible();
      }, SETTLE_DELAY_MS);
    };
    const unwatchBalance = useCreditsStore.subscribe((current, previous) => {
      if (current.credits !== previous.credits) schedule();
    });
    const unwatchDrama =
      scope === "drama"
        ? (() => {
            const unwatchJobs = useDramaJobsStore.subscribe((current, previous) => {
              if (current.settled[projectId] !== previous.settled[projectId]) schedule();
            });
            const unwatchDetails = subscribeDramaChanges(projectId, schedule);
            return () => {
              unwatchJobs();
              unwatchDetails();
            };
          })()
        : undefined;
    const unwatchRoom = room
      ? watchCanvasRoom(room, (event) => {
          if (event.type === "canvas.tasks_changed") schedule();
          if (view && event.type === "canvas.collaboration" && !event.data.revision) refresh();
        })
      : undefined;
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    const reconcile = setInterval(refreshVisible, RECONCILE_MS);
    refresh();
    return () => {
      active.current?.abort();
      active.current = null;
      queued.current = false;
      clearInterval(reconcile);
      clearTimeout(pending);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("focus", refreshVisible);
      unwatchBalance();
      unwatchDrama?.();
      unwatchRoom?.();
    };
  }, [projectId, refresh, room, scope, view]);

  return { usage: results[key] ?? null, failed: failedView === key, denied, refresh };
}
