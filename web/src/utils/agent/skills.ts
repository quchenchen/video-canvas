import type { AgentSkillDto } from "@/api/agent/type.d";

/** @ 弹层和技能广场里的一个技能选项：就是接口返回的目录项 */
export type AgentSkillOption = AgentSkillDto;

/** 技能广场的分类。标签由后端从 SKILL.md 头部透传。 */
export const SKILL_GROUPS = [
  { id: "all", label: "全部" },
  { id: "film", label: "影视" },
  { id: "short-drama", label: "短剧" },
  { id: "comic", label: "漫剧" },
  { id: "commercial", label: "广告" },
  { id: "game-mv", label: "游戏 / MV" },
  { id: "workflow", label: "画布提效" },
] as const;

export type SkillGroupId = (typeof SKILL_GROUPS)[number]["id"];

/** 每个分组认哪些 frontmatter 标签；一个技能可以同时命中多个分组。 */
const GROUP_TAGS: Record<Exclude<SkillGroupId, "all">, readonly string[]> = {
  film: ["专业影视", "影视"],
  "short-drama": ["短剧"],
  comic: ["漫剧动漫", "动漫"],
  commercial: ["商业广告", "广告"],
  "game-mv": ["游戏PV", "音乐MV"],
  workflow: ["画布提效", "工作流"],
};

/** 技能命中的分类标签（按固定分组顺序，不重复）。 */
export function skillGroupLabels(skill: AgentSkillOption): string[] {
  const tags = skill.tags ?? [];
  const labels: string[] = [];
  for (const group of SKILL_GROUPS) {
    if (group.id === "all") continue;
    if (GROUP_TAGS[group.id].some((tag) => tags.includes(tag))) labels.push(group.label);
  }
  return labels;
}

/** 按技能广场分类筛选；"all" 返回全部，保持原顺序。 */
export function filterSkillsByGroup(skills: readonly AgentSkillOption[], group: SkillGroupId) {
  if (group === "all") return [...skills];
  return skills.filter((skill) =>
    skillGroupLabels(skill).includes(SKILL_GROUPS.find((item) => item.id === group)?.label ?? ""),
  );
}

/** 快捷命令仅是内置目录的检索别名，提交时始终使用服务端名称。 */
const aliases = new Map(
  Object.entries({
    "cinematic-shot-designer": "shot-designer",
    "short-drama-hook-rewriter": "drama-hook",
    "product-hero-commercial": "product-hero",
    "storyboard-script-breakdown": "storyboard-script",
    "anime-keyframe-motion-director": "anime-motion",
    "music-mv-beat-storyboard": "mv-beat",
    "commerce-ugc-15s-ad": "commerce-ad",
    "action-choreography-director": "action-choreo",
    "game-pv-trailer-builder": "game-pv",
    "canvas-asset-wiring-auditor": "canvas-audit",
    "prompt-diagnose-aspect-reframe": "reframe-prompt",
    "character-casting-turnaround": "casting",
  }),
);
export function skillAlias(name: string): string {
  return aliases.get(name) ?? name;
}

/**
 * 按显示名、技能名、说明和标签过滤；空关键词返回全部
 * @param skills 接口返回的技能目录
 * @param query 搜索关键词
 * @returns 命中的技能，保持原顺序
 */
export function filterSkills(skills: readonly AgentSkillOption[], query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return [...skills];
  const terms = q.split(/\s+/);
  return skills.filter((s) => {
    const alias = s.source === "builtin" ? skillAlias(s.name) : s.name;
    const text = [s.title, "/" + alias, "/" + s.name, s.description, ...(s.tags ?? [])]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

/** 技能目录的加载状态 */
export type SkillsStatus = "loading" | "ready" | "error";

/**
 * 输入 / 弹出的技能菜单没有可选项时，该显示的一句提示；有可选项时返回 null
 * @param status 目录的加载状态
 * @param catalogSize 目录里的技能总数
 * @param matched 当前关键词命中的数量
 * @returns 提示文字，或 null（直接显示列表）
 */
export function skillMenuNotice(status: SkillsStatus, catalogSize: number, matched: number) {
  if (status === "loading") return "正在加载技能…";
  if (status === "error") return "技能加载失败，请用下方的技能按钮重试";
  if (matched > 0) return null;
  return catalogSize === 0 ? "还没有启用的技能" : "没有找到匹配的技能";
}
