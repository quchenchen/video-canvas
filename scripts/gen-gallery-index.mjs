#!/usr/bin/env node
// 从 ai-pose-gallery-zh 生成人物捏合三库的只读精简索引：
//   backend/internal/gallery/data/{portrait,costume,pose}.json
// 索引随二进制走（go:embed），前端一次拉全量、纯内存筛选（见 docs/design/人物捏合/参考图浏览台.md §6）。
//
// 用法：node scripts/gen-gallery-index.mjs [ai-pose-gallery-zh 的路径]
// 不带参数时用 ../ai-pose-gallery-zh。源仓库的 img/ 与 data/ 不在 MIT 覆盖范围，产物只含元数据与缩略图路径，
// 原图不落库。
//
// 字段统一为短名以省体积（三库合计 ~6,100 条）：
//   id    原始 id
//   n     展示名（服装名 / 姿势名 / 人像标题）
//   c1/c2 一级、二级分类（服装缺一级分类时按「现实」兜底，与参照产品一致）
//   tags  标签数组（服装/人像为空数组）
//   t     缩略图：相对路径（由后端拼 CDN 基址）或 https 绝对地址（第三方 CDN，原样用）
//   o     原图：同上。选进槽位、转成生成参考图时用原图，缩略图只有 4–15 KB，拿去生成会糊
//   alt   副名（服装日文名 / 人像发型名），参与检索
//   src   来源标记：local / shisei / charadb / gia-anime
//   nsfw  敏感内容（只有服装有这个字段，其余为 false）
//   hot   推荐位（人像的 热门 或 精选，合计 12 条）
//   angle 角度（只有姿势）
//   group 分组键「体系|姿势编号」（只有姿势）：同一姿势有 10–20 个角度变体，分组视图据此聚合
//
// 不写检索串：前端用 n + c1 + c2 + tags + alt 现拼，省掉服装里冗长的英文关键词。
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "../backend/internal/gallery/data");
const SRC = resolve(process.argv[2] ?? join(HERE, "../ai-pose-gallery-zh"));

/** 读一份 JSON；顶层是 {某键: [...]} 的容器时取出那个数组（源仓库有多层结构） */
function readArray(file) {
  const data = JSON.parse(readFileSync(file, "utf-8"));
  if (Array.isArray(data)) return data;
  for (const value of Object.values(data)) {
    if (Array.isArray(value) && value.length > 0 && typeof value[0] === "object") return value;
  }
  throw new Error(`${file} 里没有找到对象数组`);
}

const str = (value) => (typeof value === "string" ? value.trim() : "");
const tagsOf = (value) => (Array.isArray(value) ? value.map(str).filter(Boolean) : []);

/** 服装：四个来源文件合并，按 id 去重（后出现的同 id 覆盖前面的） */
function buildCostume() {
  const files = [
    "data/costume-zh.json", // 现实向基础库：无 source / 一级分类 / 敏感 字段
    "data/costume-shisei-zh.json", // Shisei 57 套，带多视角 views
    "data/costume-anime-zh.json", // CHARA-DB 440
    "data/costume-gia-anime-zh.json", // 动漫 1,320
  ];
  const byId = new Map();
  for (const file of files) {
    let rows;
    try {
      rows = readArray(join(SRC, file));
    } catch (error) {
      console.warn(`跳过 ${file}：${error.message}`);
      continue;
    }
    for (const row of rows) {
      const id = str(row.id);
      if (!id) continue;
      byId.set(id, {
        id,
        n: str(row.服装名称),
        // 基础库没有一级分类字段，参照产品按「现实」兜底
        c1: str(row.一级分类) || "现实",
        c2: str(row.分类),
        tags: tagsOf(row.标签),
        t: str(row.缩略图),
        o: str(row.原图) || str(row.预览图),
        alt: str(row.日文名称),
        src: str(row.source) || "local",
        nsfw: row.敏感 === true,
      });
    }
  }
  return [...byId.values()];
}

/** 姿势：体系=一级、分类=二级、角度是正交维度，group 把同一姿势的角度变体聚成一组 */
function buildPose() {
  return readArray(join(SRC, "data/pose-zh.json")).map((row) => ({
    id: str(row.id),
    n: str(row.姿势名称),
    c1: str(row.体系),
    c2: str(row.分类),
    tags: [],
    t: str(row.缩略图),
    o: str(row.原图),
    alt: "",
    src: "local",
    nsfw: false,
    angle: str(row.角度),
    group: `${str(row.体系)}|${str(row.姿势编号)}`,
  }));
}

/** 人像：分区=一级、发长=二级、发型名进 alt；热门/精选合计只有 12 条，当推荐位用 */
function buildPortrait() {
  return readArray(join(SRC, "data/portrait-zh.json")).map((row) => ({
    id: str(row.id),
    n: str(row.标题) || str(row.发型名称),
    c1: str(row.分区),
    c2: str(row.发长),
    tags: [],
    t: str(row.缩略图),
    o: str(row.原图),
    alt: str(row.发型名称),
    src: "local",
    nsfw: false,
    hot: row.热门 === true || row.精选 === true,
  }));
}

const SLOTS = [
  ["costume", buildCostume()],
  ["pose", buildPose()],
  ["portrait", buildPortrait()],
];

mkdirSync(OUT_DIR, { recursive: true });
const summary = [];
for (const [slot, rows] of SLOTS) {
  // 按 id 排序，保证同一份源数据生成的字节完全一致（revision 靠内容 hash）
  rows.sort((a, b) => a.id.localeCompare(b.id));
  const body = JSON.stringify(rows);
  writeFileSync(join(OUT_DIR, `${slot}.json`), body);
  // 按 UTF-8 字节算：中文占 3 字节，body.length 是码元数，拿它当字节会低估近 3 倍
  const bytes = Buffer.byteLength(body, "utf8");
  const gz = gzipSync(Buffer.from(body)).length;
  summary.push({
    库: slot,
    条数: rows.length,
    原始KB: Math.round(bytes / 1024),
    "gzip KB": Math.round(gz / 1024),
    一级分类数: new Set(rows.map((r) => r.c1).filter(Boolean)).size,
    二级分类数: new Set(rows.map((r) => r.c2).filter(Boolean)).size,
    本地缩略图: rows.filter((r) => !r.t.startsWith("http")).length,
    外链缩略图: rows.filter((r) => r.t.startsWith("http")).length,
  });
}
console.table(summary);
console.log(`已写入 ${OUT_DIR}`);
