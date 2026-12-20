// 3D 导演台数据层的编辑边界与保存状态判定（升级方案 D2.A / D2.B / D2.F / D8）。
// 纯数据模块：不依赖 React 与 Three.js，供编辑器接入与测试共用。

import type { DirectorScene, Stage3DState } from "@/types";

import { ensureStage3D, inspectStoredStage3D } from "./migrate";

/** 节点存储里 stage3d 的形态：旧 scene、待升级的 v1、当前 v2、未知/损坏原文 */
export type Stage3DStoredKind = "legacy" | "v1" | "v2" | "unsupported";

/** 打开节点的编辑器：旧导演台编辑器，或升级后的 3D 工作台 */
export type Stage3DEditor = "legacy" | "workbench";

/**
 * 编辑器的写入方式：
 * - legacy-scene：只写旧 data.scene，不生成 stage3d
 * - first-edit-migrate：旧档无 stage3d，首次有效修改才迁移并写 v2
 * - upgrade-v1：v1 无损读取后升级并写 v2
 * - current：直接按当前 v2 写入
 */
export type Stage3DWriteMode =
  | "none"
  | "legacy-scene"
  | "first-edit-migrate"
  | "upgrade-v1"
  | "current";

export interface Stage3DEditRule {
  /** 仅表示数据结构是否允许该编辑器写入；画布编辑权限由调用方叠加 */
  editable: boolean;
  writeMode: Stage3DWriteMode;
}

/** 读档判定节点处于哪种数据状态；未知/损坏的 stage3d 不猜测、不降级 */
export function stage3DStoredKind(data: {
  scene?: DirectorScene;
  stage3d?: unknown;
}): Stage3DStoredKind {
  const stored = inspectStoredStage3D(data.stage3d);
  if (stored.kind === "none") return "legacy";
  if (stored.kind === "v1") return "v1";
  if (stored.kind === "v2") return "v2";
  return "unsupported";
}

/** D2.A 可用性矩阵：同一数据状态下旧编辑器与新工作台各自的编辑规则 */
export function stage3DEditRule(kind: Stage3DStoredKind, editor: Stage3DEditor): Stage3DEditRule {
  if (kind === "unsupported") return { editable: false, writeMode: "none" };
  if (editor === "legacy") {
    return kind === "legacy"
      ? { editable: true, writeMode: "legacy-scene" }
      : { editable: false, writeMode: "none" };
  }
  if (kind === "legacy") return { editable: true, writeMode: "first-edit-migrate" };
  if (kind === "v1") return { editable: true, writeMode: "upgrade-v1" };
  return { editable: true, writeMode: "current" };
}

/** 按节点数据直接取某个编辑器的编辑规则 */
export function stage3DEditRuleFor(
  data: { scene?: DirectorScene; stage3d?: unknown },
  editor: Stage3DEditor,
): Stage3DEditRule {
  return stage3DEditRule(stage3DStoredKind(data), editor);
}

/**
 * 打开旧档（无 stage3d）时用于比较的内容基线：在内存里按现有迁移规则得到 v2 视图，
 * 不写回节点；未知/损坏原文返回 undefined。读取时补的默认值也在这里完成，
 * 这样“打开未改”不会被误判成有效修改。
 */
export function stage3DBaseline(data: {
  scene?: DirectorScene;
  stage3d?: unknown;
}): Stage3DState | undefined {
  return ensureStage3D(data);
}

/** 只影响查看、不算创作修改的字段：当前机位选择与节点缩略图 */
const VIEW_ONLY_FIELDS = new Set(["activeCameraId", "thumb"]);

function stableContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableContent);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key, child]) => child !== undefined && !VIEW_ONLY_FIELDS.has(key))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stableContent(child)]),
    );
  }
  return value;
}

/** 用于比较实际创作内容的规范化文本：忽略字段顺序、undefined、当前机位与缩略图 */
export function canonicalStage3DContent(state: Stage3DState): string {
  return JSON.stringify(stableContent(state));
}

/**
 * D2.B 有效修改判定：按打开时的创作内容基线比较，只有实际内容变化才算。
 * 切视角、选机位改 activeCameraId、更新缩略图、拖回原位、改完又撤回都不算；
 * 未知/损坏原文没有可编辑基线，不参与自动迁移判断。
 */
export function hasEffectiveStage3DChange(
  baseline: Stage3DState | undefined,
  current: Stage3DState | undefined,
): boolean {
  if (baseline === undefined || current === undefined) return baseline !== current;
  return canonicalStage3DContent(baseline) !== canonicalStage3DContent(current);
}

/** 顶栏保存状态：本地草稿 / 等待同步 / 保存中 / 已确认 / 保存失败 / 冲突 / 场景过大未保存 */
export type Stage3DSaveStatus =
  | "local-draft"
  | "pending-sync"
  | "syncing"
  | "confirmed"
  | "failed"
  | "conflict"
  | "too-large";

export const STAGE3D_SAVE_LABELS: Record<Stage3DSaveStatus, string> = {
  "local-draft": "本地草稿",
  "pending-sync": "等待同步",
  syncing: "保存中",
  confirmed: "已确认",
  failed: "保存失败",
  conflict: "保存冲突",
  "too-large": "场景过大未保存",
};

export interface Stage3DSaveSignals {
  /** 编辑器会话里还有未写进节点的改动（防抖窗口、未提交手势等） */
  editorDirty: boolean;
  /** 节点或本地草稿里还有未被服务端确认的内容（含等待重试/断网） */
  unconfirmed: boolean;
  /** 云端保存请求在途 */
  inFlight?: boolean;
  /** 最近一次同步失败，已达到可见阈值 */
  failed?: boolean;
  /** 协作冲突，保留本地草稿等用户处理 */
  conflict?: boolean;
  /** 场景超过体积上限，无法写入节点 */
  tooLarge?: boolean;
}

/**
 * D2.F：只有服务端确认且没有新改动时才是“已确认”；
 * 仅前端节点已更新（unconfirmed）只能算等待同步，不能显示已保存。
 */
export function resolveStage3DSaveStatus(signals: Stage3DSaveSignals): Stage3DSaveStatus {
  if (signals.conflict) return "conflict";
  if (signals.tooLarge) return "too-large";
  if (signals.failed) return "failed";
  if (signals.editorDirty) return "local-draft";
  if (signals.inFlight) return "syncing";
  if (signals.unconfirmed) return "pending-sync";
  return "confirmed";
}
