import { expect, test } from "bun:test";
import { SCENE_EXAMPLES, mergeScenePrompt } from "@/utils/director/starter-scenes";

test("场景示例覆盖人物、布景与机位，而且不要求清空旧场景", () => {
  expect(SCENE_EXAMPLES.map(([name]) => name)).toEqual(["双人对话", "单人访谈", "产品静物"]);
  for (const [, text] of SCENE_EXAMPLES) {
    expect(text).toMatch(/机位|近景|中景|特写/);
    expect(text).not.toMatch(/清空|覆盖|删除|重新搭建/);
  }
});
test("填入示例保留用户草稿，纯示例可切换，同一条不重复追加，超长不截断", () => {
  const first = SCENE_EXAMPLES[0][1];
  const next = SCENE_EXAMPLES[1][1];
  const user = "保留室内布景。";
  expect(mergeScenePrompt("", first)).toBe(first);
  expect(mergeScenePrompt(first, next)).toBe(next);
  expect(mergeScenePrompt(user, first)).toBe(user + " " + first);
  expect(mergeScenePrompt(user + " " + first, first)).toBe(user + " " + first);
  expect(mergeScenePrompt(first + user, next)).toBe(first + user + " " + next);
  expect(mergeScenePrompt("字".repeat(4000), next)).toBeNull();
});
