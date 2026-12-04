import { expect, test } from "bun:test";

import { rebaseInspectorDraft } from "@/components/timeline-editor/inspector-draft";
import { findClip, removeClip, updateClip } from "@/components/timeline-editor/model";
import { clip, sampleTimeline } from "./fixtures";

test("属性草稿合并别人的独立改动，并保留同一属性冲突供比较", () => {
  const base = sampleTimeline();
  const draft = updateClip(base, "v1", { volume: 65 });
  const independent = updateClip(base, "v1", { muted: true });
  const merged = rebaseInspectorDraft(base, draft, independent, "v1");
  expect(merged.conflict).toBe(false);
  expect(findClip(merged.timeline!, "v1")?.clip).toMatchObject({ volume: 65, muted: true });

  const concurrent = updateClip(independent, "v1", { volume: 37 });
  const comparison = rebaseInspectorDraft(base, draft, concurrent, "v1");
  expect(comparison.conflict).toBe(true);
  expect(findClip(comparison.timeline!, "v1")?.clip).toMatchObject({ volume: 65, muted: true });
  expect(rebaseInspectorDraft(base, draft, removeClip(base, "v1"), "v1").timeline).toBeNull();
});

test("远端插入相邻片段后，超出可用区间的裁剪保留草稿且不覆盖任何片段", () => {
  const base = sampleTimeline();
  const draft = updateClip(base, "v1", { outMs: 5000 });
  const current = sampleTimeline();
  current.tracks
    .find((track) => track.id === "voice1")
    ?.clips.push(clip("new", { type: "audio", startMs: 6000, outMs: 1500 }));
  expect(rebaseInspectorDraft(base, draft, current, "v1")).toEqual({
    timeline: null,
    conflict: true,
  });
});
