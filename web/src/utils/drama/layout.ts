import type { FlowNode } from "@/types";
import { isGroupNode } from "@/utils/canvas/group";
import { boundScriptDocument } from "./script-document";

/** 旧项目仅整理具有短剧身份的自由节点。 */
export function isLooseDramaNode(node: FlowNode) {
  if (isGroupNode(node) || node.parentId) return false;
  const drama = node.data.drama;
  return !!(drama?.type || drama?.board || drama?.video || boundScriptDocument(node.id, node.data));
}

/** 发给布局计算的几何与身份。排布只读取这些字段，媒体、历史、提示词和剧本正文均可省去。 */
export function dramaLayoutInput(nodes: FlowNode[]) {
  return nodes.map((node) => {
    const { id, position, type, parentId, width, height } = node;
    if (isGroupNode(node)) return { id, position, type, width, height, data: { ...node.data } };
    const { label, kind, drama, dramaLayoutGroup, mediaAspect, frameAspect, params } = node.data;
    return {
      id,
      position,
      type,
      parentId,
      width: node.measured?.width,
      height: node.measured?.height,
      data: {
        label,
        kind,
        drama,
        dramaLayoutGroup,
        mediaAspect,
        frameAspect,
        params: { ratio: params?.ratio, aspect_ratio: params?.aspect_ratio },
      },
    };
  });
}
