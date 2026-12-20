import type { ModelInfo } from "@/api/model/type";
import type { RecipeInput } from "./catalog";

/** 系列只用于检索和推荐。可用的生成方式、参考上限和参数以站点实际配置为准。 */
export const series = {
  seedance: {
    label: "Seedance 2.5 / 2.6",
    search:
      "Seedance2.5 Seedance2.6 即梦 2.5 2.6 豆包 方舟 doubao-seedance-2-6-261215 doubao-seedance-2-5-260628 doubao-seedance-2-5-flash-261115",
    pattern: /seedance[\s_-]*2[.\-_](5|6)(?!\d)/i,
  },
  seedream: {
    label: "Seedream 5.5",
    search: "Seedream5.5 即梦 5.5 豆包 方舟 doubao-seedream-5-5-261028",
    pattern: /seedream[\s_-]*5[.\-_]5(?!\d)/i,
  },
};

export type ArkFamily = keyof typeof series;
export function matchesSeries(family: ArkFamily, model: ModelInfo) {
  return [model.label, model.key, ...(model.tags ?? [])].some((s) =>
    series[family].pattern.test(s),
  );
}

export const arkExamples: RecipeInput[] = [
  {
    id: "wedding-key",
    scene: "short-drama-hook-rewriter",
    kind: "video",
    family: "seedance",
    title: "婚礼上的旧钥匙",
    groups: ["短剧"],
    mode: "文生视频",
    op: "t2v",
    imageCount: 0,
    hook: "用钥匙落桌的声音，让满场宾客突然安静。",
    need: "无需上传素材。可替换信封里的物件和新娘看向的位置。需要现场声时，请确认模型支持并开启声音生成。",
    steps: [
      "从红封破口开始，暂时不露出新娘的脸。",
      "钥匙落桌时切近景，留出反应时间。",
      "顺着视线切到空位，用反常的细节收尾。",
    ],
    example:
      "婚宴大厅，暖灯下宾客虚化。特写一双戴白纱手套的手拆开旧红封，一把黄铜钥匙滑到白瓷碟上。钥匙撞瓷发出两声轻响，背景笑声骤停。切新娘近景，她认出钥匙，手停在半空，越过镜头望向主桌。顺视线切到一把空椅子，椅背上搭着一件还在滴水的黑色雨衣。最后一拍固定机位，留住水滴。全程不加字幕。",
  },
  {
    id: "cloud-sword",
    scene: "anime-keyframe-motion-director",
    kind: "video",
    family: "seedance",
    title: "云海起剑 · 插画微动",
    groups: ["漫剧"],
    mode: "单首帧",
    op: "i2v",
    imageCount: 1,
    hook: "只让红绸、衣摆和云雾动起来，保留原画笔触。",
    need: "上传一张完整原画作为首帧，画幅跟随原图。可把红绸换成画中实际存在的飘带或披风。",
    steps: [
      "固定脸部比例和线稿粗细。",
      "同一阵风先带动红绸，再牵动衣摆。",
      "让云雾缓慢掠过远山，收势时定住人物。",
    ],
    example:
      "从原画构图起镜。人物立在云海上方，手中长剑保持原有长度与握法。风从画面左侧吹来，红绸先向右扬起，衣摆慢半拍跟上，几缕头发拂过脸侧。人物垂腕收剑，剑尖微微下沉后停住。远山不动，薄云缓慢向右流淌。镜头固定，保留水墨晕染、面部线条和衣服原有色块。",
  },
  {
    id: "last-train",
    scene: "cinematic-shot-designer",
    kind: "video",
    family: "seedance",
    title: "末班车 · 隔窗告别",
    groups: ["影视"],
    mode: "首尾帧",
    op: "i2v",
    imageCount: 2,
    hook: "从抬起手到缓缓放下，用一段连续动作连接两张图。",
    need: "依次添加两张不同的图片，首帧为站台举手，尾帧为车窗掠过后手臂落下。两图画幅和人物方位保持一致，输出跟随首帧。",
    steps: [
      "核对伞柄位置和列车行进方向。",
      "让车窗倒影经过人物侧脸，只做一次轻微跟移。",
      "手臂自然垂落，留半拍稳定在尾帧。",
    ],
    example:
      "雨夜站台，从首帧中撑红伞的人举手告别开始。列车向右缓慢启动，暖色车窗倒影逐扇扫过侧脸。人物目光随最后一扇车窗移动，举起的手从指尖开始放松，手肘弯曲，手臂垂回身侧。镜头同向轻移后停稳，让姿势和构图自然落入尾帧。红伞始终握在另一只手里，雨势均匀，一镜到底。",
  },
  {
    id: "commuter-cup",
    scene: "commerce-ugc-15s-ad",
    kind: "video",
    family: "seedance",
    title: "通勤杯 · 单手开盖",
    groups: ["广告"],
    mode: "多参全能参考",
    op: "omni",
    imageCount: 2,
    hook: "用人物和商品两份参考，拍清一只手如何开盖。",
    need: "图片 1 是人物，图片 2 是带按键的通勤杯。可按模型支持范围追加动作视频或故事版作构图参考。请先确认真实商品的开盖方式。",
    steps: [
      "先交代一只手正提着包。",
      "镜头靠近杯盖，完整拍下拇指按键和盖子弹开。",
      "回到中景，杯身朝向镜头，核对标签与结构。",
    ],
    example:
      "人物外形和服装参考图片 1，杯身、按键、铰链和标签严格参考图片 2。清晨，通勤者站在停靠的电车旁，左手提包，右手握杯。切到右手特写，拇指按下杯盖前侧按键，盖子绕后侧铰链弹起，杯身保持直立。切回半身，人物把杯子略微转向镜头，露出标签。自然光，生活记录感，不添加广告字样或性能数据。",
  },
  {
    id: "lantern-poster",
    scene: "comic-drama",
    kind: "image",
    family: "seedream",
    title: "灯市游园 · 国风海报",
    groups: ["漫剧", "广告"],
    mode: "文生图",
    op: "t2i",
    imageCount: 0,
    hook: "用灯笼引出标题和人物，留出一块真正能排字的夜空。",
    need: "无需上传图片。把示例中的活动名换成实际标题，建议使用竖幅，出图后逐字核对。",
    steps: [
      "先确定主标题和上方留白。",
      "用近处红灯、人物和远处商铺分出三层。",
      "核对标题笔画、手指和伞柄，避免装饰遮字。",
    ],
    example:
      "制作一张国风灯会竖版海报，主标题仅写「灯市游园」四个汉字。画面上方三分之一是干净的靛青夜空，暖白行楷标题从右向左分两列竖排，字形清楚。下方一位穿赭黄色外袍的女子提着纸灯回眸，前景红纸伞裁入画角，后方的灯街渐远。版画刻线与宣纸颗粒，朱红、青黛、淡金三色。其余招牌留白，不出现其他文字和标记。",
  },
  {
    id: "salt-lake-vertical",
    preferredRatio: "9:16",
    scene: "prompt-diagnose-aspect-reframe",
    kind: "image",
    family: "seedream",
    title: "盐湖旅拍 · 竖版扩图",
    groups: ["影视"],
    mode: "单图编辑",
    op: "i2i",
    imageCount: 1,
    hook: "横图改竖屏，向上补天空、向下接倒影，人物比例不变。",
    need: "一张带地平线和人物的横幅照片。选择支持竖幅输出的模型，优先使用 9:16。编辑后检查人物和水中倒影。",
    steps: [
      "锁定人物、衣着和原图地平线。",
      "保持原始比例，向上下两端补足画面。",
      "检查远山接缝、反射方向与边缘重复。",
    ],
    example:
      "把这张横幅盐湖照片扩展成竖版构图。保留人物五官、衣着、姿势和原有比例，人物脚底与水面接触的位置不变。上方延展原图蓝天，让稀疏的云自然变小，顶部留出干净空间。下方按原有光线延长浅水倒影，保持地平线水平、远山轮廓连贯。不要把人物拉高，不复制第二个人，不添加文字。",
  },
  {
    id: "noodle-shop-pair",
    scene: "short-drama",
    kind: "image",
    family: "seedream",
    title: "雪夜小店 · 双人同框",
    groups: ["短剧", "影视"],
    mode: "多图合成",
    op: "i2i",
    imageCount: 2,
    hook: "两张人物图合成一场对手戏，固定座次、视线和光源。",
    need: "按顺序上传两张不同的人物定妆照。图 1 对应画面左侧，图 2 对应右侧。使用有权使用的素材。",
    steps: [
      "先指定两人的座次与眼神方向。",
      "用同一桌面和顶灯统一透视、肤色与投影。",
      "检查面容、围巾和手部是否串到对方身上。",
    ],
    example:
      "把图片 1 的人物放在画面左侧，保留原有脸型、发型和外套。图片 2 的人物坐在右侧，保留其发型和围巾。雪夜的街边面馆，两人隔着一张窄木桌相对而坐。左侧人物把热面推向桌子中央，右侧人物低头看碗，双手握住一双筷子。平视双人中景，一盏暖色顶灯照亮两个人，窗外冷色雪光勾出轮廓，背景没有其他人物。只输出一张连贯的剧照，不做左右拼贴。",
  },
];
