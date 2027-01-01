import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FrameCompare, LookPicker, ShotPlayer } from "@/pages/canvas/agent/preview-controls";

test("分镜预览保留缺图镜头和可读时长", () => {
  const html = renderToStaticMarkup(
    <ShotPlayer
      frames={[
        { id: "1", title: "倒影", src: null },
        { id: "2", title: "街角", src: "/assets/frame.png" },
      ]}
      times={[15, 35]}
      selected={0}
      onSelect={() => {}}
    />,
  );
  expect(html).toContain("倒影");
  expect(html).toContain("街角");
  expect(html).toContain("5.0 秒");
  expect(html).toContain("播放分镜");
});
test("原图和结果分别展示，并能用键盘调节比较范围", () => {
  const html = renderToStaticMarkup(<FrameCompare before="/a.png" after="/b.png" />);
  expect(html).toContain("/a.png");
  expect(html).toContain("/b.png");
  expect(html).toContain('type="range"');
  expect(html).toContain("拖动对比");
});
test("无图或运行中不可询价，试色始终与真实结果区分", () => {
  const render = (locked: boolean) =>
    renderToStaticMarkup(
      <LookPicker
        frames={[{ id: "a", title: "雨", src: "/a.png" }]}
        locked={locked ? "运行中" : ""}
        onRequest={async () => true}
      />,
    );
  expect(render(true)).toContain("运行中");
  expect(render(true)).toContain("disabled");
  expect(render(false)).toContain("写入提示词并询价");
  expect(render(false)).toContain("本地试色");
});
