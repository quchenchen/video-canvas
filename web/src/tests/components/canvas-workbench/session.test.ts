import { expect, test } from "bun:test";

import { collaborationCapabilities } from "@/components/canvas-workbench/canvas-session";
import { createSharedViewerSession } from "@/hooks/canvas-session-factories";
import { createCanvasSessionResources } from "@/hooks/canvas-session-resources";
import { mapCanvasProject } from "@/api/canvas";
import {
  createCanvasEditingActions,
  createCanvasViewActions,
  resolveCanvasActions,
} from "@/components/canvas-workbench/canvas-actions";

test("个人与协作共用编辑动作标识和快捷键，查看者只获得视图动作", () => {
  let opened = 0;
  const commands = { undo: () => true, redo: () => true, openTaskHistory: () => opened++ };
  const noop = () => {};
  const { actions } = createCanvasEditingActions(
    { commands },
    {
      addAtCenter: noop,
      uploadAtCenter: noop,
      openAssetPicker: noop,
      tool: "select",
      setTool: noop,
    },
  );
  const view = createCanvasViewActions({
    background: "dots",
    changeBackground: noop,
    minimap: false,
    toggleMinimap: noop,
    openShortcuts: noop,
    zoom: { increase: noop, decrease: noop, fit: noop, reset: noop },
  });
  const state = {
    mode: "collaboration-editor" as const,
    role: "owner" as const,
    title: "画布",
    saveStatus: "saved" as const,
    revision: 1,
    pendingCount: 0,
    conflictCount: 0,
    ended: false,
    capabilities: collaborationCapabilities("owner", true, false),
    canUndo: true,
    canRedo: true,
  };
  const personal = { ...state, mode: "personal" as const };
  const viewer = {
    ...state,
    mode: "shared-viewer" as const,
    role: "viewer" as const,
    capabilities: new Set<never>(),
  };
  const labels = (current: typeof state | typeof personal | typeof viewer) =>
    resolveCanvasActions(current, actions, "editing").map(({ id, label, shortcut }) => ({
      id,
      label,
      shortcut,
    }));
  expect(labels(state)).toEqual(labels(personal));
  expect(labels(state).map(({ id }) => id)).toEqual(
    expect.arrayContaining(["add-node", "canvas-tools", "undo", "redo"]),
  );
  expect(labels(viewer)).toEqual([]);
  expect(
    resolveCanvasActions(viewer, view.buttons, "view").map(({ id, shortcut }) => [id, shortcut]),
  ).toEqual([
    ["minimap", undefined],
    ["shortcuts", "?"],
  ]);
  expect(opened).toBe(0);
});

test("动作目录按权限、位置和状态筛选，禁用动作不会执行", () => {
  let invoked = 0;
  const state = {
    mode: "collaboration-editor" as const,
    role: "editor" as const,
    title: "协作画布",
    saveStatus: "conflict" as const,
    revision: 3,
    pendingCount: 1,
    conflictCount: 1,
    ended: false,
    capabilities: collaborationCapabilities("editor", false, false),
  };
  const actions = resolveCanvasActions(
    state,
    [
      {
        id: "members",
        label: "成员",
        placement: "header",
        capability: "manage-members",
        onInvoke: () => {
          invoked++;
        },
      },
      {
        id: "history",
        label: "历史",
        placement: "header",
        capability: "history",
        disabled: (session) => session.conflictCount > 0,
        onInvoke: () => {
          invoked++;
        },
      },
      {
        id: "leave",
        label: "退出",
        placement: "danger",
        capability: "leave",
        onInvoke: () => {
          invoked++;
        },
      },
    ],
    "header",
  );
  expect(actions.map(({ id }) => id)).toEqual(["history"]);
  expect(actions[0]?.disabled).toBe(true);
  actions[0]?.invoke();
  expect(invoked).toBe(0);
});

test("动作目录包含添加节点、上传、选择和抓手控制", () => {
  const calls: string[] = [];
  const state = {
    mode: "personal" as const,
    role: "owner" as const,
    title: "个人画布",
    saveStatus: "saved" as const,
    revision: 1,
    pendingCount: 0,
    conflictCount: 0,
    ended: false,
    capabilities: new Set(["edit-graph"] as const),
  };
  const commands = { undo: () => false, redo: () => false, openTaskHistory: () => {} };
  const editor = {
    tool: "select" as const,
    setTool: (tool: string) => calls.push(tool),
    addAtCenter: () => calls.push("add"),
    uploadAtCenter: () => calls.push("upload"),
    openAssetPicker: () => calls.push("assets"),
  };
  const { actions: catalog } = createCanvasEditingActions({ commands }, editor);
  const actions = resolveCanvasActions(state, catalog, "editing");
  expect(actions.map(({ id, control }) => [id, control])).toEqual([
    ["add-node", "add-node"],
    ["canvas-tools", "tools"],
    ["assets", undefined],
  ]);
  const add = actions.find((action) => action.control === "add-node");
  const tools = actions.find((action) => action.control === "tools");
  add?.onUpload();
  tools?.onToolChange("pan");
  const ended = resolveCanvasActions({ ...state, ended: true }, catalog, "editing");
  ended.find((action) => action.control === "add-node")?.onUpload();
  ended.find((action) => action.control === "tools")?.onToolChange("select");
  expect(calls).toEqual(["upload", "pan"]);
});

test("会话释放器只执行一次所有资源清理", () => {
  const events: string[] = [];
  const resources = createCanvasSessionResources();
  resources.own(() => events.push("graph"));
  resources.own(() => events.push("export"));
  resources.dispose();
  resources.dispose();
  expect(events).toEqual(["graph", "export"]);
});

test("collaboration edit, generation, library and management permissions are independent", () => {
  const member = collaborationCapabilities("editor", false, true);
  expect(member.has("edit-graph")).toBe(true);
  expect(member.has("copy-to-library")).toBe(true);
  expect(member.has("task-history")).toBe(true);
  expect(member.has("generate")).toBe(false);
  expect(member.has("manage-members")).toBe(false);
  expect(collaborationCapabilities("owner", true, true).has("manage-members")).toBe(true);
});

test("共享会话开放刷新、退出和观看能力，且不开放写入或任务", async () => {
  const canvas = mapCanvasProject({
    id: "reader",
    title: "共享画布",
    revision: 7,
    collaboration_epoch: 2,
    payload_json: {},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  });
  const refresh = async () => true;
  const session = createSharedViewerSession(canvas, {
    viewer: {
      autoRefresh: true,
      refreshSeconds: 5,
      live: false,
      setAutoRefresh: () => {},
      setRefreshSeconds: () => {},
      setLive: () => {},
    },
    leave: async () => {},
    refresh,
    refreshFailed: false,
    dispose: () => {},
  });
  expect(session.graph.policy).toBe("readonly");
  expect(session.state.capabilities).toEqual(new Set(["leave", "live-watch"]));
  expect(session.tasks).toBeUndefined();
  expect(session.graph.read()).toBe(canvas.graph);
  expect(session.graph.getVersion()).toBe(7);
  const original = session.graph.read();
  session.graph.render({ ...canvas.graph, viewport: { x: 4, y: 3, zoom: 2 } });
  session.graph.changed();
  expect(await session.graph.flush()).toBe(true);
  expect(session.graph.read()).toBe(original);
  expect(session.graph.getVersion()).toBe(7);
  expect(session.commands.retrySync).toBe(refresh);
  expect(await session.commands.rename("修改")).toBe(false);
  expect(session.commands.undo()).toBe(false);
});
