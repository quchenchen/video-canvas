/** 资产面板和底部小镜输入框共用同一组可编辑的布景示例。 */
export const SCENE_EXAMPLES = [
  [
    "双人对话",
    "在咖啡馆窗边摆一张小桌，让两个人相对而坐。安排一个双人中景，再从同一侧拍两人的正反打。",
  ],
  [
    "单人访谈",
    "让受访者坐在书架前，身体略朝窗边，视线看向镜头旁的采访者。用平视中景和侧面近景，保留窗边柔光。",
  ],
  [
    "产品静物",
    "把产品放在展台中央，背景留白，从左后方打光。主机位略低于产品顶部，再加一个俯拍特写。",
  ],
] as const;

export const SCENE_PROMPT_LIMIT = 4000;

/** 只替换未编辑的场景示例。用户输入、备注和已有的构图要求都应保留。 */
export function mergeScenePrompt(current: string, example: string): string | null {
  if (!example.trim() || current.trimEnd().endsWith(example)) return current;
  const replace = !current.trim() || SCENE_EXAMPLES.some(([, text]) => current === text);
  const next = replace ? example : current + " " + example;
  return next.length <= SCENE_PROMPT_LIMIT ? next : null;
}
