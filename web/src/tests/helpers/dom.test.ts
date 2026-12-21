import { expect, mock, test } from "bun:test";
import { createElement, useEffect } from "react";
import { installDom } from "@/tests/helpers/dom";

test("销毁 DOM 后不会向旧文档继续派发 selectionchange", async () => {
  const env = await installDom();
  const document = env.win.document;
  const selectionChanged = mock(() => {});
  document.addEventListener("selectionchange", selectionChanged);
  try {
    document.body.textContent = "待选中的文本";
    env.win.getSelection()?.selectAllChildren(document.body);
  } finally {
    env.restore();
  }
  /** jsdom 在零延时定时器中派发 selectionchange，等这次事件循环结束再检查。 */
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(selectionChanged).not.toHaveBeenCalled();
});

test("文本选区提供无布局环境所需的几何 API", async () => {
  const env = await installDom();
  try {
    const range = env.win.document.createRange();
    range.selectNodeContents(env.win.document.body);
    expect(range.getClientRects().length).toBe(0);
    expect(range.getBoundingClientRect()).toMatchObject({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
  } finally {
    env.restore();
  }
});

test("销毁 DOM 时卸载已经移除容器但仍有订阅的 React 根", async () => {
  const env = await installDom();
  const unsubscribe = mock(() => {});
  function Probe() {
    useEffect(() => unsubscribe, []);
    return null;
  }
  try {
    const view = await env.mount(createElement(Probe));
    view.container.remove();
  } finally {
    env.restore();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
