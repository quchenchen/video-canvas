import { clipEnd, findClip, updateClip } from "./model";
import type { EditorClip, EditorTimeline } from "./types";

function equal(first: unknown, second: unknown) {
  return first === second || JSON.stringify(first) === JSON.stringify(second);
}

function mergeFields<T extends object>(
  base: T,
  draft: T,
  current: T,
): { merged: T; conflict: boolean } {
  const merged = { ...current };
  let conflict = false;
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (equal(draft[key], base[key])) continue;
    if (key === "text" || key === "overlay") {
      const original = base[key];
      const edited = draft[key];
      const remote = current[key];
      if (
        original &&
        edited &&
        remote &&
        typeof original === "object" &&
        typeof edited === "object" &&
        typeof remote === "object"
      ) {
        const nested = mergeFields(original, edited, remote);
        Object.assign(merged, { [key]: nested.merged });
        conflict ||= nested.conflict;
        continue;
      }
    }
    conflict ||= !equal(current[key], base[key]) && !equal(current[key], draft[key]);
    merged[key] = draft[key];
  }
  return { merged, conflict };
}

export function rebaseInspectorDraft(
  base: EditorTimeline,
  draft: EditorTimeline,
  current: EditorTimeline,
  clipId: string,
): { timeline: EditorTimeline | null; conflict: boolean } {
  const original = findClip(base, clipId);
  const edited = findClip(draft, clipId)?.clip;
  const remote = findClip(current, clipId);
  if (!original || !edited || !remote || remote.track.locked || edited.type !== remote.clip.type) {
    return { timeline: null, conflict: true };
  }
  const { merged, conflict } = mergeFields<EditorClip>(original.clip, edited, remote.clip);
  if (equal(merged, remote.clip)) return { timeline: current, conflict };
  const timingChanged =
    merged.startMs !== remote.clip.startMs ||
    merged.inMs !== remote.clip.inMs ||
    merged.outMs !== remote.clip.outMs;
  if (timingChanged && original.track.id !== remote.track.id) {
    return { timeline: null, conflict: true };
  }
  const timeline = updateClip(current, clipId, merged);
  const next = findClip(timeline, clipId);
  if (
    timingChanged &&
    next &&
    next.track.kind !== "main" &&
    next.track.clips.some(
      (other) =>
        other.id !== clipId &&
        other.startMs < clipEnd(next.clip) &&
        clipEnd(other) > next.clip.startMs,
    )
  ) {
    return { timeline: null, conflict: true };
  }
  return { timeline, conflict };
}
