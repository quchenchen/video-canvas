import type { AgentSkillDto } from "@/api/agent/type";
import { skillAlias, skillGroupLabels, SKILL_GROUPS } from "@/utils/agent/skills";
import type { RecipeRule } from "@/utils/conversation/recipe";
import { arkExamples, series, type ArkFamily } from "./ark-examples";
import { cases } from "./cases";

export { compatible, referenceIssue } from "@/utils/conversation/recipe";

export const kindLabels = {
  all: "全部",
  image: "图片模板",
  skill: "小镜技能",
  workflow: "画布工作流",
  video: "视频策略",
} as const;
export type CatalogKind = keyof typeof kindLabels;
type BaseEntry = {
  id: string;
  scene: string;
  short: string;
  title: string;
  hook: string;
  need: string;
  value: string;
  example: string;
  steps: string[];
  cover?: number;
  groups: string[];
};
export type Recipe = BaseEntry &
  RecipeRule & {
    kind: "image" | "video";
    mode: string;
    family?: ArkFamily;
    preferredRatio?: string;
    skill?: never;
  };
export type Entry = Recipe | (BaseEntry & { kind: "skill" | "workflow"; skill: AgentSkillDto });
export const CASTING = "character-casting-turnaround";
export const STAGE = "sculta-3d";
export const AUDIT = "canvas-asset-wiring-auditor";

export type RecipeInput = Omit<Recipe, "cover" | "value" | "short">;
function recipe(input: RecipeInput): Recipe {
  return { ...input, cover: cases.get(input.scene)?.cover, value: input.hook, short: input.title };
}
/** 均为生成表单预填，不授予 Agent 工具，也不注册新技能。 */
export const recipes: Recipe[] = [
  recipe({
    id: "forest-product",
    scene: "product-hero-commercial",
    kind: "image",
    title: "雨林香氛主视觉",
    groups: ["广告"],
    mode: "商品参考图",
    op: "i2i",
    hook: "用柔和的林间光勾出瓶身轮廓。",
    need: "商品正面图、品牌配色。请使用有权使用的原图。",
    steps: [
      "保留瓶型、瓶盖和标识。",
      "用苔石、浅景深与侧逆光表现湿度。",
      "检查玻璃边缘和折射是否自然。",
    ],
    example:
      "青绿色玻璃香水置于潮湿的苔石上，保留原瓶盖比例和瓶身轮廓。薄雾中有一道柔和侧逆光，玻璃折角留有水珠，背景森林虚化，画面上方保留文案空间。",
  }),
  recipe({
    id: "costume-plate",
    scene: CASTING,
    kind: "image",
    title: "人物定妆三视图",
    groups: ["影视"],
    mode: "角色设定图",
    op: "t2i",
    hook: "正、侧、背三视图与头像放在同一张设定图上。",
    need: "人物设定文字。若模型同时支持图生图，也可加一张人物参考。",
    steps: [
      "固定人物的发型、服装、配饰。",
      "三个视角的站姿和身高保持一致。",
      "用中性光线和背景呈现轮廓。",
    ],
    example:
      "上世纪三十年代的海岛守塔人，齐耳黑发，朱红围巾，深青色航海夹克。米色无缝背景，左侧清晰头像，右侧依次为全身正面、侧面、背面三视图。各视角身高、服装与配饰一致，完整保留鞋子。",
  }),
  recipe({
    id: "desert-motion",
    scene: "action-choreography-director",
    kind: "video",
    title: "沙丘交锋 · 起势到收势",
    groups: ["影视"],
    mode: "首尾帧",
    op: "i2v",
    hook: "用两张关键画面，控制人物的起点和落点。",
    need: "先加首帧，再加尾帧。检查两张图的画幅、人物左右关系和姿势是否连贯。",
    steps: [
      "首帧锁定双方起势与地平线。",
      "用一个动作和一条主运镜过渡。",
      "尾帧锁定收势，核对人物方向。",
    ],
    example:
      "从首帧的持杖对峙起，左侧人物向前跨一步，右侧人物抬杖格挡，随后两人停在尾帧的收势姿态。摄影机在同一侧平稳横移，沙尘随落脚扬起。",
  }),
  recipe({
    id: "concert-omni",
    scene: "music-mv-beat-storyboard",
    kind: "video",
    title: "舞台亮相 · 多参卡点",
    groups: ["游戏 / MV"],
    mode: "多参全能参考",
    op: "omni",
    hook: "用人物、舞台和节拍参考安排一段副歌亮相。",
    need: "人物图或舞台图。音乐、参考视频和故事版按需添加，具体类型以模型能力为准。",
    steps: [
      "角色参考确定人物身份。",
      "舞台参考约束空间，音乐标出节奏。",
      "可选故事版仅作构图参考。",
    ],
    example:
      "人物以角色参考为准，舞台维持蓝色逆光。歌手抬头靠近话筒，副歌首拍亮起粉色追光，镜头从中景缓慢推进，停在眼神特写。",
  }),
  ...arkExamples.map(recipe),
];
const order = [
  "product-hero-commercial",
  "cinematic-shot-designer",
  "action-choreography-director",
  "director",
  "short-drama-hook-rewriter",
  "anime-keyframe-motion-director",
  "storyboard-script-breakdown",
  "music-mv-beat-storyboard",
  CASTING,
  AUDIT,
];
function asEntry(skill: AgentSkillDto): Entry {
  const builtin = skill.source === "builtin";
  const info = builtin ? cases.get(skill.name) : undefined;
  const workflow =
    builtin && (skill.name === "director" || skill.name === AUDIT || skill.name === STAGE);
  return {
    skill,
    id: skill.name,
    title: skill.title,
    kind: workflow ? "workflow" : "skill",
    scene: builtin ? skill.name : "team/" + skill.name,
    groups: skillGroupLabels(skill),
    short: skill.title,
    hook: skill.description,
    value: skill.description,
    steps: [],
    example: "",
    need: "在对话里说明你的目标和可用材料。",
    ...info,
  };
}
export function catalogEntries(skills: readonly AgentSkillDto[]): Entry[] {
  const rank = (s: Entry) => {
    const i = order.indexOf(s.scene);
    return i < 0 ? order.length : i;
  };
  return [...recipes, ...skills.map(asEntry)].sort((a, b) => rank(a) - rank(b));
}
export function entryPath(s: Entry) {
  return "/skills/" + s.kind + "/" + encodeURIComponent(s.id);
}
export function filterEntries(
  entries: readonly Entry[],
  query: string,
  kind: string,
  group: string,
): Entry[] {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const label = SKILL_GROUPS.find((g) => g.id === group)?.label;
  const visible = entries.filter((s) => {
    if (kind !== "all" && s.kind !== kind) return false;
    if (group !== "all" && label && !s.groups.includes(label)) return false;
    const alias = s.skill?.source === "builtin" ? skillAlias(s.id) : s.id;
    const text = [
      s.title,
      s.short,
      s.hook,
      s.skill?.description,
      kindLabels[s.kind],
      s.scene === STAGE ? "3D 导演台" : "",
      s.skill ? "/" + alias : s.mode,
      !s.skill && s.family ? series[s.family].search : "",
      "/" + s.id,
      ...s.groups,
      ...(s.skill?.tags ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  if (kind !== "all") return visible;
  // 同一场景在“全部”只展示一次，详情给出其他使用方式。
  const distinct = new Map<string, Entry>();
  for (const item of visible)
    if (!distinct.has(item.scene) || (item.scene === CASTING && item.skill))
      distinct.set(item.scene, item);
  return [...distinct.values()];
}
