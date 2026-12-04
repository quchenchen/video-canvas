import { expect, spyOn, test } from "bun:test";

import type { CanvasAgentSuggestion } from "@/api/canvas/collaboration";
import { installDom } from "@/tests/helpers/dom";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";

test("小镜建议冲突后重新比较，以新版本提交同一条建议", async () => {
  const dom = await installDom();
  const { CollaborationAgentSuggestions } =
    await import("@/pages/canvas/collaboration-agent-suggestions");
  const item: CanvasAgentSuggestion = {
    id: "suggestion",
    revision: 8,
    available: true,
    fields: [{ recordId: "node", field: "data.prompt", current: "旧稿", proposed: "建议稿" }],
  };
  const get = spyOn(service, "get")
    .mockResolvedValueOnce([item])
    .mockResolvedValueOnce([
      { ...item, revision: 9, fields: [{ ...item.fields[0], current: "网页新稿" }] },
    ]);
  const post = spyOn(service, "post")
    .mockRejectedValueOnce(new ApiError("冲突", 30001, 409))
    .mockResolvedValueOnce({ status: "applied", revision: 10 });
  let applied = 0;
  const view = await dom.mount(
    <CollaborationAgentSuggestions
      canvasId="canvas"
      epoch={1}
      open
      setOpen={() => {}}
      onApply={() => applied++}
    />,
  );
  const apply = () =>
    dom.act(async () => {
      const button = [...dom.win.document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === "应用建议",
      );
      expect(button).toBeDefined();
      button?.click();
    });
  try {
    expect(dom.win.document.body.textContent).toContain("旧稿");
    await apply();
    expect(applied).toBe(0);
    expect(dom.win.document.body.textContent).toContain("网页新稿");
    await apply();
    expect(applied).toBe(1);
    expect(post.mock.calls.map((call) => call[1])).toEqual([
      { epoch: 1, revision: 8, apply: true },
      { epoch: 1, revision: 9, apply: true },
    ]);
    expect(dom.win.document.body.textContent).toContain("没有待处理的建议");
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});
