import type { CharacterBuildSlot, NodeCharacterBuild } from "@/types";

/** 三个参考槽位的顺序与中文名，与后端 canvasgraph 的 slotKeys 一致 */
export const CHARACTER_BUILD_SLOTS = [
  { key: "portrait", name: "人像" },
  { key: "costume", name: "服装" },
  { key: "pose", name: "姿势" },
] as const;

/** 画风预设，与后端 stylePresets 及原站 STYLE_PRESETS 一致；key 对应 characterBuild.stylePreset */
export const CHARACTER_BUILD_STYLES: { key: string; label: string }[] = [
  { key: "", label: "无预设（跟随参考图）" },
  { key: "realistic", label: "写实人像写真" },
  { key: "fashion", label: "日韩杂志画报" },
  { key: "film", label: "复古胶片写真" },
  { key: "semi_real", label: "2.5D 游戏原画立绘" },
  { key: "anime", label: "日系二次元插画" },
  { key: "cel_anime", label: "新海诚感动画电影" },
  { key: "manga", label: "日式黑白漫画网点" },
  { key: "render3d", label: "3D 次世代角色渲染" },
  { key: "chibi_box", label: "3D 潮玩手办质感" },
  { key: "cyberpunk", label: "赛博朋克霓虹" },
  { key: "concept_sheet", label: "角色设定集立绘（纯白底）" },
];

const STYLE_PROMPTS: Record<string, string> = {
  realistic:
    "写实商业摄影级质感，85mm 人像镜头，自然柔和光影，真实肌肤纹理与织物细节，8k 高清画质。",
  fashion: "日韩时尚穿搭杂志画报风格，干净极简摄影棚背景，高级色调，突出人物颜值与服装剪裁。",
  film: "35mm 富士胶片摄影质感，轻微胶片颗粒，柔和复古暖调，自然街拍光影与电影呼吸感。",
  semi_real: "2.5D 半写实高精度游戏角色原画，唯美厚涂光影，精致五官与华丽布料金属质感。",
  anime: "日系精致二次元插画风格，细腻赛璐璐与厚涂光影过渡，动漫角色立绘质感，色彩通透干净。",
  cel_anime: "动画电影级画面质感，清澈高饱和光影，细腻体积光与发丝高光，干净唯美的动漫色彩。",
  manga: "日本黑白漫画原稿风格，利落精准的G笔线稿，细腻漫画网点纸阴影与层次对比。",
  render3d:
    "Unreal Engine 5 / Octane Render 次世代 3D 角色渲染，细腻次表面散射肌肤材质，电影级布光。",
  chibi_box: "高品质 PVC 涂装完成品手办质感，柔和摄影棚柔光箱布光，精致材质高光与微距景深。",
  cyberpunk: "赛博朋克科幻视觉风格，雨夜霓虹冷暖双色轮廓光，未来感材质反光与电影级氛围。",
  concept_sheet:
    "标准角色设定集全身立绘，纯白干净无杂物背景，均匀漫反射布光，清晰展示全身服装结构与配饰细节。",
};

/**
 * 按三槽位配方组装语义提示词，与后端 composeCharacterBuildPrompt 一致：
 * 「图1人像 + 图2服装 + 图3姿势 + 风格」。编号只数**有真实参考图**的槽位（assetId 非空）：
 * 上传槽位天然有；内置库槽位在选图时被转存成用户素材后也有。只有内置库 id、没转存的槽位没有图，
 * 退回纯文字描述。
 */
export function composeCharacterBuildPrompt(build: NodeCharacterBuild): string {
  const portrait = build.portrait ?? null;
  const costume = build.costume ?? null;
  const pose = build.pose ?? null;
  const styleKey = build.stylePreset ?? "";

  let imgIdx = 0;
  const nextImg = () => ++imgIdx;

  const clauses: string[] = [];
  if (portrait) {
    clauses.push(
      portrait.assetId
        ? `• 人物：图${nextImg()}中的人物，保持其脸型、五官、发型和发色一致。人物的肤色必须与图1人物一致，所有裸露皮肤必须与脸部肤色统一。`
        : "• 人物：以选中的内置人像参考为人物基准，保持其脸型、五官、发型和发色一致。",
    );
  }
  if (costume) {
    clauses.push(
      costume.assetId
        ? `• 服装：让人物穿上图${nextImg()}中展示的整套服装和配饰，每件单品的颜色、款式、面料与配饰都以图${imgIdx}为准。`
        : "• 服装：让人物穿上选中的内置服装参考（整套服装和配饰）。",
    );
  }
  if (pose) {
    clauses.push(
      pose.assetId
        ? `• 姿势：按照图${nextImg()}中人体模型的动作和镜头角度摆姿势；仅参考姿势与构图，不复制图中人物的外观与服装。`
        : "• 姿势：按照选中的内置姿势参考（人体模型的动作和镜头角度）摆姿势。",
    );
  }
  if (clauses.length === 0) return "请先选择人像/服装/姿势参考图。";

  const lines = [`请根据提供的 ${imgIdx} 张参考图，生成一张完整的人物图像：`, ...clauses];
  const style = STYLE_PROMPTS[styleKey];
  if (style) lines.push(`• 风格：${style} 人物比例协调，手部与五官自然，光影统一。`);
  lines.push("画面中没有任何文字、标志或水印。");
  return lines.join("\n");
}

/**
 * 取三槽位里能进参考图的素材 id，按人像/服装/姿势顺序（即参考图编号顺序）。
 * 只看 assetId，不看 source：内置库的图被转存成素材后同样有 assetId，它和自传图一样要进编号通道。
 */
export function characterBuildRefIds(build: NodeCharacterBuild): string[] {
  const ids: string[] = [];
  for (const slot of CHARACTER_BUILD_SLOTS) {
    const item = build[slot.key] as CharacterBuildSlot | null | undefined;
    if (item?.assetId) ids.push(item.assetId);
  }
  return ids;
}
