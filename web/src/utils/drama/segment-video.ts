import type { CanvasNodeData } from "@/types";

/** 片段视频的固定节点 id，与服务端的画布投影一致。 */
export const segmentVideoId = (segmentId: string) => `video_${segmentId}`;

/** 只有片段自己的节点参与双向同步，复制的节点独立编辑。 */
export function boundSegmentVideo(nodeId: string, data?: CanvasNodeData) {
  const video = data?.drama?.video;
  return data?.kind === "video" && video && nodeId === segmentVideoId(video.segmentId)
    ? video
    : undefined;
}

/** 片场再次生成时主预览跟随最新任务，采用版的素材和历史仍由片段服务维护。 */
export function segmentVideoPreview(nodeId: string, data: CanvasNodeData): CanvasNodeData {
  const taskId = data.pendingTaskIds?.at(-1);
  if (!taskId || !boundSegmentVideo(nodeId, data)) return data;
  return { ...data, status: "running", taskId };
}
