import { expect, test } from "bun:test";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { VideoPlayer } from "@/components/video-player";

async function player() {
  const dom = await installStaticMotionDom();
  let plays = 0;
  const proto = dom.win.HTMLMediaElement.prototype;
  proto.play = async () => {
    plays++;
  };
  proto.pause = () => {};
  proto.load = () => {};
  const { container, unmount } = await dom.mount(<VideoPlayer src="/files/movie.mp4" />);
  const start = container.querySelector("button")!;
  const ring = () => container.querySelector("svg[viewBox='0 0 28 28']");
  const cleanup = async () => {
    await unmount();
    dom.restore();
  };
  return { start, dom, container, ring, cleanup, plays: () => plays };
}

test("视频首帧一到即开播，快速命中不挂载旋转环", async () => {
  const ctx = await player();
  try {
    expect(ctx.container.querySelector("video")).toBeNull();
    await ctx.dom.click(ctx.start);
    const video = ctx.container.querySelector("video")!;
    expect(ctx.plays()).toBe(0);
    await ctx.dom.act(() => {
      video.dispatchEvent(new Event("loadeddata"));
    });
    expect(ctx.plays()).toBe(1);
    expect(ctx.ring()).toBeNull();
    expect(ctx.container.querySelector("[role=status]")?.textContent).toBe("");
  } finally {
    await ctx.cleanup();
  }
}, 30000);

test("慢加载时只延迟旋转环，读屏立即获知加载状态，收到首帧清除加载提示", async () => {
  const ctx = await player();
  try {
    await ctx.dom.click(ctx.start);
    expect(ctx.container.querySelector("[role=status]")?.textContent).not.toBe("");
    expect(ctx.ring()).toBeNull();
    const deadline = Date.now() + 2000;
    while (!ctx.ring() && Date.now() < deadline) await ctx.dom.flush(10);
    expect(ctx.ring()).not.toBeNull();
    await ctx.dom.act(() => {
      ctx.container.querySelector("video")!.dispatchEvent(new Event("loadeddata"));
    });
    expect(ctx.ring()).toBeNull();
    expect(ctx.plays()).toBe(1);
  } finally {
    await ctx.cleanup();
  }
}, 30000);
