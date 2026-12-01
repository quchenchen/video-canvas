import { useMemo } from "react";

import { listCanvasTaskSummaries } from "@/api/canvas/collaboration";
import { getGenerationTasksByIds } from "@/api/generation-task";
import type { TaskView } from "@/api/generation-task/type";
import type { CanvasTaskRow, CanvasTasksAdapter } from "@/components/canvas-workbench/task-history";
import { useTasksStore } from "@/store/tasks";
import type { FlowNode } from "@/types";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import { isGroupNode } from "@/utils/canvas/group";
import { taskKey } from "@/utils/tasks/status";
import { watchCanvasRoom } from "@/utils/ws/canvas-room";

function collectTaskIds(nodes: FlowNode[]) {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (isGroupNode(node)) continue;
    if (node.data.taskId) ids.add(node.data.taskId);
    for (const id of node.data.pendingTaskIds ?? []) ids.add(id);
    for (const output of node.data.outputs ?? []) if (output.taskId) ids.add(output.taskId);
  }
  return [...ids];
}

function taskAdapter(
  load: (signal?: AbortSignal) => Promise<CanvasTaskRow[]>,
  canShowDetails: boolean,
): CanvasTasksAdapter {
  let refreshed: { signal?: AbortSignal; rows: CanvasTaskRow[] } | undefined;
  return {
    canShowDetails,
    list: (signal) => {
      const result = refreshed;
      refreshed = undefined;
      return result && result.signal === signal ? Promise.resolve(result.rows) : load(signal);
    },
    refresh: async (signal) => {
      const rows = await load(signal);
      if (!signal?.aborted) refreshed = { signal, rows };
    },
  };
}

export function usePersonalTaskAdapter(getNodes: () => FlowNode[]): CanvasTasksAdapter {
  return useMemo(() => {
    function rowsFor(authorized: readonly TaskView[]) {
      const tasks = useTasksStore.getState().tasks;
      return authorized
        .map((task) => tasks[taskKey(task.id)] ?? task)
        .sort((left, right) => right.created_at.localeCompare(left.created_at))
        .map((task) => ({
          key: taskKey(task.id),
          nodeId: task.node_id,
          kind: task.kind,
          status: task.status,
          timestamp: task.created_at,
          privateDetail: task.model_id,
          credits: task.charged_credits ?? task.credits,
        }));
    }

    const authorizedByRequest = new WeakMap<AbortSignal, readonly TaskView[]>();
    const adapter = taskAdapter(async (signal) => {
      const views = await getGenerationTasksByIds(collectTaskIds(getNodes()), signal);
      signal?.throwIfAborted();
      if (signal) authorizedByRequest.set(signal, views);
      useTasksStore.getState().upsertMany(views);
      return rowsFor(views);
    }, true);
    return {
      ...adapter,
      subscribe: (signal, onChange) =>
        useTasksStore.subscribe((current, previous) => {
          if (current.tasks === previous.tasks) return;
          const authorized = authorizedByRequest.get(signal);
          if (authorized) onChange(rowsFor(authorized));
        }),
    };
  }, [getNodes]);
}

export function useCollaborationTaskAdapter(canvasId: string, epoch: CanvasVersion) {
  return useMemo(() => {
    const load = async (signal?: AbortSignal) => {
      const items = await listCanvasTaskSummaries(canvasId, epoch, signal);
      return items.map((task) => ({
        key: `${task.kind}:${task.id}`,
        nodeId: task.nodeId,
        kind: task.kind,
        status: task.status,
        timestamp: task.updatedAt,
        detail: task.username,
      }));
    };
    return {
      ...taskAdapter(load, false),
      subscribe: (signal, onChange) =>
        subscribeToCollaborationTasks(canvasId, epoch, signal, async () => {
          const rows = await load(signal);
          if (!signal.aborted) onChange(rows);
        }),
    } satisfies CanvasTasksAdapter;
  }, [canvasId, epoch]);
}

function subscribeToCollaborationTasks(
  canvasId: string,
  epoch: CanvasVersion,
  signal: AbortSignal,
  update: () => Promise<void>,
) {
  let busy = false;
  let pending = false;
  let lastRead = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    if (signal.aborted || busy || timer !== undefined || !pending) return;
    const delay = 400 - (performance.now() - lastRead);
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        refresh();
      }, delay);
      return;
    }
    pending = false;
    busy = true;
    lastRead = performance.now();
    void update()
      .catch(() => {})
      .finally(() => {
        busy = false;
        refresh();
      });
  };
  const unwatch = watchCanvasRoom(canvasId, (event) => {
    if (
      event.type !== "subscribed" &&
      !(event.type === "canvas.tasks_changed" && event.data.epoch === epoch) &&
      !(event.type === "canvas.collaboration" && event.data.epoch === epoch && event.data.revision)
    )
      return;
    pending = true;
    refresh();
  });
  return () => {
    pending = false;
    clearTimeout(timer);
    unwatch();
  };
}
