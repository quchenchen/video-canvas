import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const source = new URL("../../../", import.meta.url);
const workbench = new URL("components/canvas-workbench/", source);

test("画布请求、Agent 宿主和共享版本策略通过正式会话边界接入", () => {
  const read = (name: string) => readFileSync(new URL(name, source), "utf8");
  for (const name of [
    "components/canvas-editor/canvas-editor.tsx",
    "components/canvas-workbench/canvas-menu.tsx",
  ]) {
    expect(read(name)).not.toMatch(/import\s*\{\s*createCanvas\s*\}/);
  }
  for (const name of ["flow.tsx", "collaboration.tsx"]) {
    expect(read(`pages/canvas/${name}`)).not.toMatch(
      /<AgentHostProvider|from "@\/api\/canvas\/collaboration"/,
    );
  }
  expect(read("pages/canvas/canvas-sharing-extension.tsx")).not.toContain("session.state.mode");
  expect(read("components/canvas-workbench/canvas-actions.ts")).toContain(
    'id: "canvas-background"',
  );
  expect(read("components/canvas-workbench/canvas-actions.ts")).toContain('id: "new-canvas"');
});

test("编辑器通过正式适配器连接图谱，不负责会话持久化", () => {
  const editor = readFileSync(
    new URL("components/canvas-editor/canvas-editor.tsx", source),
    "utf8",
  );
  expect(editor).toMatch(/graphAdapter[,:]/);
  expect(editor).not.toMatch(
    /CanvasCollaborationEditor|collaboration\?:|useCanvasGraphAdapter|useCanvasPersistence/,
  );
});

test("工作台不依赖画布页面、会话持久化或任务请求", () => {
  for (const name of readdirSync(workbench)) {
    const content = readFileSync(new URL(name, workbench), "utf8");
    expect(content.replace(/^import type\b[^;]+;/gm, "")).not.toMatch(
      /from ["']@\/(?:pages\/|api\/|hooks\/use-canvas-(?:persistence|collaboration))/,
    );
  }
});

test("个人与协作共用共享扩展，分享弹窗只消费数据适配器", () => {
  for (const page of ["personal-workbench.tsx", "collaboration-workbench.tsx"]) {
    expect(readFileSync(new URL(`pages/canvas/${page}`, source), "utf8")).toMatch(
      /useCanvasSharingExtension\(/,
    );
  }
  const menu = readFileSync(new URL("canvas-menu.tsx", workbench), "utf8");
  expect(menu).not.toMatch(/DramaShareDialog|CanvasModeDialog/);
  const dialog = readFileSync(new URL("pages/drama/share-dialog.tsx", source), "utf8");
  expect(dialog).not.toMatch(/from "@\/api\/canvas|canvasMemberRequests|collaborationRevision/);
  expect(dialog).toMatch(/prepareTransfer\(/);
});

test("视图控件从公共动作目录消费小地图、缩放和快捷键", () => {
  const view = readFileSync(new URL("view-controls.tsx", workbench), "utf8");
  expect(view).toMatch(/createCanvasViewActions\(/);
  expect(view).toMatch(/resolveCanvasActions\(/);
});

test.each(["personal-workbench.tsx", "collaboration-workbench.tsx", "shared-reader.tsx"])(
  "%s 的主入口使用共同工作台布局",
  (name) => {
    const page = readFileSync(new URL(`pages/canvas/${name}`, source), "utf8");
    expect(page).toMatch(
      name === "shared-reader.tsx" ? /<CanvasWorkbench[\s>]/ : /<EditableCanvasWorkbench[\s>]/,
    );
    expect(/CanvasChrome|CollaborationChrome|<WorkspaceChrome[\s>]/.test(page)).toBe(false);
  },
);

test("短剧资产画布的工具栏复用声明式动作目录", () => {
  const overlay = readFileSync(new URL("pages/drama/workspace/assets-overlay.tsx", source), "utf8");
  const toolbar = readFileSync(new URL("bottom-toolbar.tsx", workbench), "utf8");
  expect(overlay).toMatch(/<BottomToolbar orientation="horizontal"/);
  expect(toolbar).toMatch(/createCanvasEditingActions\(session, editor/);
  expect(toolbar).toMatch(/resolveCanvasActions\(session.state/);
  expect(overlay).not.toMatch(/canUndo=|canRedo=|onUndo=|onRedo=/);
});

test("共享查看的刷新控制由查看会话适配器提供", () => {
  const reader = readFileSync(new URL("pages/canvas/shared-reader.tsx", source), "utf8");
  expect(reader).toMatch(/useSharedCanvasSession/);
  expect(reader).not.toMatch(/watchCanvasRoom\(/);
  expect(reader).not.toMatch(/setInterval\(sync/);
});

test("公共导出动作由工作台解析并交给顶栏或菜单渲染", () => {
  const menu = readFileSync(new URL("canvas-menu.tsx", workbench), "utf8");
  const collaboration = readFileSync(
    new URL("pages/canvas/collaboration-workbench.tsx", source),
    "utf8",
  );
  const actions = readFileSync(new URL("canvas-actions.ts", workbench), "utf8");
  expect(actions).toContain('id: "export"');
  expect(menu).not.toContain("导出画布");
  expect(collaboration).not.toContain('id: "export"');
});

test("公共菜单由工作台拥有，画布入口不再注入页面级菜单组件", () => {
  const workbenchSource = readFileSync(new URL("canvas-workbench.tsx", workbench), "utf8");
  expect(workbenchSource).toMatch(/<CanvasMenu actions=\{menuActions\}/);
  expect(workbenchSource).not.toMatch(/renderHeaderMenu/);
  expect(workbenchSource).toMatch(/const session = useCanvasSession\(\)/);
  expect(workbenchSource).not.toMatch(/CanvasSessionProvider/);
  expect(
    readFileSync(new URL("pages/canvas/editable-canvas-workbench.tsx", source), "utf8"),
  ).not.toMatch(/CanvasMenu|renderHeaderMenu/);
  expect(readFileSync(new URL("pages/canvas/shared-reader.tsx", source), "utf8")).not.toMatch(
    /from "\.\/chrome\/top-left-bar"/,
  );
});

test("第 12 节：三个画布入口与短剧资产复用 CanvasEditor", () => {
  for (const page of [
    "pages/canvas/flow.tsx",
    "pages/canvas/collaboration.tsx",
    "pages/canvas/shared-reader.tsx",
    "pages/drama/workspace/assets-area.tsx",
  ]) {
    const entry = readFileSync(new URL(page, source), "utf8");
    expect(entry).toMatch(/<CanvasEditor[\s>]/);
    expect(entry).toMatch(/graphAdapter=/);
    expect(entry).not.toMatch(/<SharedCanvasScene|<AgentDock/);
  }
  expect(
    readFileSync(new URL("components/canvas-editor/canvas-editor.tsx", source), "utf8"),
  ).toMatch(/<SharedCanvasScene graph=\{graph\}/);
});

test("快捷键面板权限由工作台统一派生", () => {
  const entry = readFileSync(new URL("canvas-workbench.tsx", workbench), "utf8");
  expect(entry).toMatch(/scope: canEdit \? "editor" : "viewer"/);
  for (const page of ["editable-canvas-workbench.tsx", "shared-reader.tsx"]) {
    expect(readFileSync(new URL(`pages/canvas/${page}`, source), "utf8")).not.toMatch(
      /scope: "viewer"|const scope =/,
    );
  }
});

test("编辑器的写入策略来自图谱适配器", () => {
  const adapter = readFileSync(
    new URL("components/canvas-editor/graph-adapter.ts", source),
    "utf8",
  );
  const editor = readFileSync(
    new URL("components/canvas-editor/canvas-editor.tsx", source),
    "utf8",
  );
  expect(adapter).toMatch(/policy:/);
  expect(editor).toMatch(/graphAdapter\.policy/);
  expect(editor).not.toMatch(/const \{ readOnly, connect/);
});

test("编辑器节点和工作台读取正式会话，编辑入口复用宿主", () => {
  const editor = readFileSync(
    new URL("components/canvas-editor/canvas-editor.tsx", source),
    "utf8",
  );
  const session = readFileSync(
    new URL("components/canvas-workbench/canvas-session.ts", source),
    "utf8",
  );
  const host = readFileSync(new URL("pages/canvas/editable-canvas-workbench.tsx", source), "utf8");
  const node = readFileSync(new URL("components/canvas-editor/node-overlays.tsx", source), "utf8");
  const generation = readFileSync(new URL("hooks/use-task-generation.ts", source), "utf8");
  expect(editor).toMatch(/sessionHost\?:/);
  expect(editor).toMatch(/CanvasSessionHost host=\{sessionHost\}/);
  expect(host).toMatch(/<CanvasSessionProvider value=\{session\}>/);
  expect(host).toMatch(/<CanvasWorkbench[\s>]/);
  expect(node).toMatch(/library\.add\(/);
  expect(node).not.toMatch(/copyCanvasAssetToLibrary/);
  expect(generation).toMatch(/useCanvasGeneration\(\)/);
  expect(session).not.toMatch(/CanvasGenerationContext|CanvasLibraryContext/);
});

test("CanvasSession 生命周期和查看控制契约是完整的", () => {
  const session = readFileSync(
    new URL("components/canvas-workbench/canvas-session.ts", source),
    "utf8",
  );
  expect(session).toMatch(/dispose: \(\) => void/);
  expect(session).toMatch(/viewer\?:/);
  expect(session).not.toMatch(/dispose\?:/);
});

test("统一工作台负责在真实卸载时释放当前会话资源", () => {
  const workbenchSource = readFileSync(
    new URL("components/canvas-workbench/canvas-workbench.tsx", source),
    "utf8",
  );
  expect(workbenchSource).toMatch(/disposeRef/);
  expect(workbenchSource).toMatch(/queueMicrotask/);
  expect(workbenchSource).toMatch(/disposeRef\.current\(\)/);
});

test("工作台提供统一账号工具栏挂载点", () => {
  const toolbar = readFileSync(
    new URL("components/canvas-workbench/canvas-account-toolbar.tsx", source),
    "utf8",
  );
  expect(toolbar).toMatch(/data-canvas-account-toolbar/);
});

test("账号工具栏不再通过画布页面兼容入口导出", () => {
  const sources = [
    "pages/drama/workspace/topbar.tsx",
    "pages/marketing/detail/top-bar.tsx",
    "pages/cli/authorize.tsx",
    "components/home/sidebar-account.tsx",
    "components/home/site-header.tsx",
    "components/home/app-sidebar.tsx",
  ].map((name) => readFileSync(new URL(name, source), "utf8"));
  expect(sources.join("\n")).not.toMatch(/pages\/canvas\/chrome\/top-right-bar/);
});
