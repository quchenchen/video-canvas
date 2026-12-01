import { expect, test } from "bun:test";
import { boundScriptDocument } from "@/utils/drama/script-document";
test("剧本文本只有原节点能打开短剧编辑器，复制的文本可独立编辑", () => {
  const binding = { key: "ep1", doc: "episode" as const, episode: 2, locked: true };
  const data = {
    kind: "script" as const,
    label: "第二集",
    drama: { episodes: [2], scriptDocument: binding },
  };
  expect(boundScriptDocument("script_ep1", data)).toEqual(binding);
  expect(boundScriptDocument("copy", data)).toBeUndefined();
});
