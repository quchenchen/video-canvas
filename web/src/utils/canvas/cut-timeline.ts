import type { AssetDto } from "@/api/asset/type";
import { clipLength, MAX_IMAGE_MS, timelineEnd } from "@/components/timeline-editor/model";
import type { EditorClip, ClipMedia, EditorTimeline } from "@/components/timeline-editor/types";
import { assetClip, thumbUrlOf } from "@/utils/drama/timeline";

/** 放上轨时保存素材引用和时长，断开来源节点后仍能继续剪。 */
export function cutClip(asset: AssetDto, label: string): EditorClip {
  const clip = assetClip(asset);
  return {
    ...clip,
    ref: null,
    host: {
      assetId: asset.id,
      src: asset.url,
      label,
      durationMs: asset.kind === "image" ? MAX_IMAGE_MS : clip.outMs,
    },
  };
}

/** 编辑器创建的文字片段没有素材引用，导入时缺失的素材也保留原有时长。 */
export function cutMedia(clip: EditorClip): ClipMedia {
  const host = clip.host as { src?: string; label?: string; durationMs?: number } | null;
  const url = host?.src || null;
  return {
    state: url || clip.type === "text" ? "ready" : "broken",
    url,
    label: clip.text?.text || host?.label || "素材已失效",
    durationMs: host?.durationMs || clipLength(clip),
    thumbUrl: url && clip.type !== "text" ? thumbUrlOf(url, clip.type) : null,
  };
}

/** 取时间线上最早的可见镜头；相同起点优先取上层轨道。 */
export function cutSummary(timeline: EditorTimeline) {
  let cover: EditorClip | null = null;
  let count = 0;
  let audioOnly = true;
  for (const track of timeline.tracks) {
    count += track.clips.length;
    for (const clip of track.clips) {
      if (clip.type !== "audio") audioOnly = false;
      if (
        track.hidden ||
        clip.overlay?.opacity === 0 ||
        (clip.type !== "video" && clip.type !== "image")
      )
        continue;
      if (!cover || clip.startMs < cover.startMs) cover = clip;
    }
  }
  return { cover, count, audioOnly: count > 0 && audioOnly, durationMs: timelineEnd(timeline) };
}
