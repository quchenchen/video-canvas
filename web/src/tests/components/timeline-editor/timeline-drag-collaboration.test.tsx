import { expect, test } from "bun:test";
import { useEffect, useState } from "react";
import { findClip, updateClip } from "@/components/timeline-editor/model";
import { useTimelineDrag } from "@/components/timeline-editor/timeline/use-timeline-drag";
import type { EditorTimeline } from "@/components/timeline-editor/types";
import { installDom } from "@/tests/helpers/dom";
import { host, sampleTimeline } from "./fixtures";

test("拖动后、松手前收到远端修改时，分别交出手势基线和编辑草稿", async () => {
  const dom = await installDom();
  const base = sampleTimeline();
  const remote = updateClip(base, "a", { muted: true });
  const commits: EditorTimeline[] = [];
  const drafts: { base: EditorTimeline; value: EditorTimeline; clipId: string }[] = [];
  let applyRemote = () => {};
  function Editor() {
    const [timeline, setTimeline] = useState(base);
    useEffect(() => {
      applyRemote = () => setTimeline(remote);
    }, []);
    const input = {
      timeline,
      host: host(),
      player: {
        time: () => 0,
        playing: () => false,
        duration: () => 0,
        seek: () => {},
        pause: () => {},
        toggle: () => {},
        subscribe: () => () => {},
      },
      pps: 100,
      snapOn: false,
      readOnly: false,
      onChange: (next: EditorTimeline) => commits.push(next),
      onClipDraft: (value: (typeof drafts)[number]) => drafts.push(value),
      onError: () => {},
      onSelect: () => {},
      timeAt: () => 0,
      laneAt: () => null,
    };
    const drag = useTimelineDrag(input);
    return <button onPointerDown={(event) => drag.startClip(event, "v1", "fadeIn")} />;
  }
  const view = await dom.mount(<Editor />);
  const button = view.container.querySelector("button")!;
  try {
    await dom.act(async () => {
      button.dispatchEvent(new dom.win.MouseEvent("pointerdown", { bubbles: true, clientX: 0 }));
    });
    await dom.act(async () => {
      dom.win.dispatchEvent(new dom.win.MouseEvent("pointermove", { clientX: 30 }));
    });
    await dom.act(async () => applyRemote());
    await dom.act(async () => {
      dom.win.dispatchEvent(new dom.win.MouseEvent("pointerup", { clientX: 30 }));
    });
    expect(commits).toEqual([]);
    expect(drafts[0]?.base).toBe(base);
    expect(drafts[0]?.clipId).toBe("v1");
    expect(findClip(drafts[0]!.value, "v1")?.clip.fadeInMs).toBe(300);
  } finally {
    await view.unmount();
    dom.restore();
  }
});
