import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cases } from "@/components/skills/cases";
import { skillAlias } from "@/utils/agent/skills";
import {
  catalogEntries,
  filterEntries,
  recipes,
  compatible,
  referenceIssue,
  type Entry,
} from "@/components/skills/catalog";
import { defaultCapabilities } from "@/utils/admin/model-template";
import type { AgentSkillDto } from "@/api/agent/type";
import type { ModelInfo, GenerationOp } from "@/api/model/type";
const cast: AgentSkillDto = {
  name: "character-casting-turnaround",
  title: "角色选角与三视图一致性定妆",
  description: "定妆",
  source: "builtin",
  tags: ["影视", "角色"],
};
const team: AgentSkillDto = {
  name: "team",
  title: "团队排片",
  description: "剪辑",
  source: "imported",
  tags: ["自制"],
};
const gallery = () => catalogEntries([cast, team]);
const filter = (entries: Entry[], query = "", kind = "all", group = "all") =>
  filterEntries(entries, query, kind, group);
const backend = new URL("../../../../../backend/", import.meta.url);
test.skipIf(!existsSync(backend))("广场案例只引用仍在发布的内置技能", () => {
  const root = new URL("internal/agent/skills/skills/", backend);
  const names = [...cases.keys()];
  expect(names.filter((name) => !existsSync(new URL(name + "/SKILL.md", root)))).toEqual([]);
});
test("所有内置案例均可按快捷命令检索", () => {
  const entries = catalogEntries(
    [...cases].map(([name, sample]) => ({
      name,
      title: sample.short,
      description: sample.hook,
      source: "builtin",
    })),
  );
  for (const name of cases.keys()) {
    const matches = filter(entries, "/" + skillAlias(name));
    expect(matches.some((entry) => entry.skill?.name === name)).toBe(true);
  }
});
test("首屏按场景去重，模板和技能可独立查找，导入条目用真实目录", () => {
  const entries = gallery();
  expect(filter(entries).filter((item) => item.scene === cast.name)).toHaveLength(1);
  expect(filter(entries, "三视图", "image")[0]?.id).toBe("costume-plate");
  expect(filter(entries, "/casting 角色", "skill", "film")[0]?.skill?.name).toBe(cast.name);
  expect(filter(entries, "自制")[0]?.title).toBe("团队排片");
  expect(filter(entries, "团队", "workflow")).toEqual([]);
  expect(catalogEntries([]).every((e) => !e.skill)).toBe(true);
});
test("只有内置工作流需要专用目标，导入项不会继承同名能力", () => {
  const entry = (source: AgentSkillDto["source"]) =>
    catalogEntries([{ ...team, name: "director", source }]).find((e) => e.skill)!;
  expect(entry("builtin").kind).toBe("workflow");
  expect(entry("imported").kind).toBe("skill");
  expect(entry("imported").cover).toBeUndefined();
});
function model(ops: GenerationOp[], max = 2): ModelInfo {
  const capabilities = defaultCapabilities("video");
  capabilities.ops = ops;
  capabilities.refs.image = { on: true, max, max_mb: 10 };
  return {
    key: "video",
    label: "本地",
    kind: "video",
    capabilities,
    pricing: { billing: "per_call", unit: 1 },
  };
}
test("首尾帧要求两个可用图片位，不降级成单帧，故事版只出现在多参参考", () => {
  const frames = recipes.find((e) => e.id === "desert-motion")!;
  const omni = recipes.find((e) => e.id === "concert-omni")!;
  expect(compatible(frames, model(["i2v"], 1))).toBe(false);
  expect(compatible(frames, model(["i2v"], 2))).toBe(true);
  expect(compatible(frames, model(["omni"]))).toBe(false);
  expect(compatible(omni, model(["omni"]))).toBe(true);
  expect(JSON.stringify(frames)).not.toContain("故事版");
  expect(omni.need).toContain("故事版");
  expect(referenceIssue(frames, ["image"])).toContain("首帧");
  expect(referenceIssue(frames, ["image", "image"])).toBeNull();
  expect(referenceIssue(frames, ["image", "image", "image"])).toBeTruthy();
  expect(referenceIssue(omni, ["image", "audio"])).toBeNull();
});
test("图片模板只验证用户所选模型能力，不把提示词当技能执行", () => {
  const perfume = recipes.find((e) => e.id === "forest-product")!;
  const photo = { ...model(["t2i", "i2i"]), kind: "image" };
  expect(compatible(perfume, photo)).toBe(true);
  photo.capabilities.refs.image.on = false;
  expect(compatible(perfume, photo)).toBe(false);
  expect(referenceIssue(perfume, [])).toBeTruthy();
  expect(
    referenceIssue(
      recipes.find((r) => r.id === "costume-plate")!,
      [],
    ),
  ).toBeNull();
});

test("按 Seedance 2.5、2.6 和 Seedream 5.5 版本或任务找同一批案例，不增加技能", () => {
  const entries = catalogEntries([]);
  const ids = (s: string) =>
    filter(entries, s)
      .map((e) => e.id)
      .sort();
  const videos = ["last-train", "wedding-key", "cloud-sword", "commuter-cup"].sort();
  for (const key of [
    "Seedance 2.5",
    "Seedance2.6",
    "doubao-seedance-2-6-261215",
    "doubao-seedance-2-5-260628",
    "即梦 2.6",
  ])
    expect(ids(key)).toEqual(videos);
  const images = ["lantern-poster", "salt-lake-vertical", "noodle-shop-pair"].sort();
  for (const key of ["Seedream 5.5", "Seedream5.5", "doubao-seedream-5-5-261028"])
    expect(ids(key)).toEqual(images);
  expect(ids("Seedream 扩图")).toEqual(["salt-lake-vertical"]);
  expect(ids("Seedance 首尾帧")).toEqual(["last-train"]);
  const items = recipes.filter((r) => videos.includes(r.id) || images.includes(r.id));
  expect(new Set(items.map((r) => r.cover)).size).toBe(7);
  for (const item of items) {
    expect(item.cover).toBeDefined();
    expect(item.steps).toHaveLength(3);
    if (item.op !== "omni") expect(JSON.stringify(item)).not.toContain("故事版");
  }
});
