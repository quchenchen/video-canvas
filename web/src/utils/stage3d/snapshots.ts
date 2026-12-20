// 持久快照的纯逻辑：名额校验、发送到画布节点/来源线、删除只移除列表引用。
import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import type {
  CameraPose,
  CanvasEdge,
  CanvasNode,
  CharacterPose,
  DirectorScene,
  FlowNode,
  Stage3DSnapshot,
} from "@/types";
import type { EditorStageExtras } from "@/utils/stage3d/editor-scene";

import { newNodeLabel } from "@/utils/canvas/node-label";
import { nodeFrameSize } from "@/utils/canvas/node-frame";
import { placeBeside } from "@/utils/canvas/place-beside";

/** 持久快照上限（与后端 canvasdoc 校验一致） */
export const STAGE3D_MAX_SNAPSHOTS = 24;

/** 发起抓取时冻结的不可变输入：场景、视觉设置、临时姿态与已采样的相机姿态 */
export type FrozenSnapshotCapture = {
  /** 冻结的场景副本（播放头/拖动后续变化不影响本批抓取） */
  scene: DirectorScene;
  /** 冻结的场景独有字段（灯光、背景、关节微调等） */
  extras: EditorStageExtras;
  /** 冻结的资产重试计数 */
  assetRetry: Record<string, number>;
  /** 冻结的未记录临时姿态（按对象 id） */
  pending: Record<string, CharacterPose | CameraPose>;
  /** 人物采样的帧时间（A→B 运镜时取量化后的帧时间） */
  time: number;
  /** 冻结的相机姿态（A→B 运镜取该帧位姿，否则按原轨道/临时姿态） */
  cameraPose: CameraPose;
};

/** 一条持久快照抓取任务：保存到编辑器会话里，切页/收起面板不丢队列与重试文件 */
export type SnapshotCaptureJob = {
  id: string;
  cameraId: string;
  cameraLabel: string;
  /** 请求抓取时的播放头时间（秒），进度文案展示用 */
  time: number;
  status: "capturing" | "uploading" | "failed";
  error?: string;
  /** 发起抓取时的导演台会话编号：会话切换后异步结果一律丢弃 */
  sessionId: number;
  /** 已拍好但上传失败时保留文件，重试只重传、不重拍 */
  file?: File;
  /** 发起时冻结的抓取输入 */
  frozen: FrozenSnapshotCapture;
};

export function remainingSnapshotSlots(snapshots: readonly Stage3DSnapshot[]): number {
  return Math.max(0, STAGE3D_MAX_SNAPSHOTS - snapshots.length);
}

/** 批量抓取/保存前的前置名额校验：超限整批拒绝，不先拍一部分 */
export function checkSnapshotQuota(
  snapshots: readonly Stage3DSnapshot[],
  count: number,
): { ok: true } | { ok: false; message: string } {
  const remaining = remainingSnapshotSlots(snapshots);
  if (count <= remaining) return { ok: true };
  return {
    ok: false,
    message:
      remaining === 0
        ? `快照已达 ${STAGE3D_MAX_SNAPSHOTS} 个上限，请先删除不用的快照`
        : `快照还剩 ${remaining} 个名额，本次需要 ${count} 个，无法整批保存`,
  };
}

export function nextSnapshotLabel(
  cameraLabel: string,
  snapshots: readonly Stage3DSnapshot[],
): string {
  const base = `${cameraLabel} 快照`;
  if (!snapshots.some((item) => item.label === base)) return base;
  for (let i = 2; ; i++) {
    const label = `${base} ${i}`;
    if (!snapshots.some((item) => item.label === label)) return label;
  }
}

/**
 * 把选中的快照复用既有 `assetId` 建为图片节点并各建一根来源线；
 * 一批发送合并为一步画布撤销（由调用方 record 一次），不改动实习列表。
 */
export function buildSnapshotSendNodes(input: {
  source: CanvasNode;
  nodes: FlowNode[];
  snapshots: readonly Stage3DSnapshot[];
  assetUrls: Record<string, string>;
  /** 已上传素材的像素尺寸（按素材 ID）：按真实画幅占位与写入 mediaAspect */
  assetDimensions?: Record<string, { width: number; height: number }>;
  newId?: () => string;
  edgeId?: () => string;
}): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { source, snapshots } = input;
  if (snapshots.length === 0) return { nodes: [], edges: [] };
  const newId = input.newId ?? (() => crypto.randomUUID());
  const edgeId = input.edgeId ?? (() => crypto.randomUUID());
  const occupied: FlowNode[] = [...input.nodes];
  const labels = input.nodes.map((node) => node.data.label);
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  for (const snapshot of snapshots) {
    const src = input.assetUrls[snapshot.assetId];
    if (!src) continue;
    const dimensions = input.assetDimensions?.[snapshot.assetId];
    const aspect =
      dimensions && dimensions.width > 0 && dimensions.height > 0
        ? dimensions.width / dimensions.height
        : 1;
    const size = nodeFrameSize(aspect);
    const { x, y } = placeBeside({ source, nodes: occupied, size });
    const label = newNodeLabel(`${source.data.label}·${snapshot.label}`, labels);
    labels.push(label);
    const node: CanvasNode = {
      id: newId(),
      type: "canvas",
      position: { x, y },
      data: {
        kind: "image",
        label,
        status: "done",
        uploaded: true,
        mediaType: "image",
        mediaAspect: aspect,
        assetId: snapshot.assetId,
        src,
        fileName: `${snapshot.label}.jpg`,
      },
    };
    nodes.push(node);
    occupied.push({ ...node, ...size });
    edges.push({
      id: edgeId(),
      source: source.id,
      target: node.id,
      sourceHandle: null,
      targetHandle: null,
      ...ANIMATED_EDGE_OPTIONS,
    });
  }
  return { nodes, edges };
}
