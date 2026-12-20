import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { MemoryRouter, Route, Routes } from "react-router";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";
import { homePageTitle } from "@/utils/page-title";
import { useComposerStore } from "@/store/composer";
import SkillsPage from "@/pages/skills";

const skill = { name: "rain", title: "雨夜分镜", description: "分析列车灯光", source: "imported" };
let dom: DomEnv;
let unmount: (() => Promise<void>) | undefined;
const initial = useComposerStore.getState();
beforeEach(async () => {
  dom = await installStaticMotionDom();
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  mock.restore();
  useComposerStore.setState(initial, true);
  dom?.restore();
});
async function open(path = "/skills") {
  const view = await dom.mount(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/skills" element={<SkillsPage />} />
        <Route path="/skills/:kind/:name" element={<SkillsPage />} />
        <Route path="/" element={<div>创作页</div>} />
      </Routes>
    </MemoryRouter>,
  );
  unmount = view.unmount;
  await dom.flush();
  return view.container;
}
test("广场与详情使用独立地址，返回后保留关键词和类别", async () => {
  const get = spyOn(service, "get").mockResolvedValue([skill]);
  const el = await open();
  expect(get.mock.calls[0]?.[0]).toBe("/agent/skills");
  expect(homePageTitle("/skills/skill/rain")).toContain("技能广场");
  await dom.click(el.querySelector('[data-filter="skill"]'));
  await dom.type(el.querySelector("input"), "列车");
  await dom.click(el.querySelector('a[href^="/skills/skill/rain"]'));
  expect(el.querySelector("h1")?.textContent).toBe(skill.title);
  expect(el.querySelector('a[href="/canvases"]')).toBeTruthy();
  expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
  await dom.click(el.querySelector('a[href^="/skills?"]'));
  expect(el.querySelector("input")?.value).toBe("列车");
  expect(el.querySelector('[data-filter="skill"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(el.querySelector('[href^="/skills/example/"]')).toBeNull();
});
test("详情直达检查启用目录，不把同名导入技能当作配图案例", async () => {
  spyOn(service, "get").mockResolvedValue([{ ...skill, name: "casting" }]);
  const el = await open("/skills/skill/casting");
  expect(el.textContent).toContain(skill.description);
  expect(el.querySelector("img")).toBeNull();
  expect(el.textContent).not.toContain("三视图");
});
test("停用、缺失和无效深链没有使用入口", async () => {
  spyOn(service, "get").mockResolvedValue([]);
  const el = await open("/skills/skill/rain");
  expect(el.textContent).toContain("技能已停用或不存在");
  expect(el.querySelector('a[href="/canvases"]')).toBeNull();
});
test("目录故障时示例仍可浏览，重试后只列出返回的技能", async () => {
  spyOn(service, "get").mockRejectedValueOnce(new Error("offline")).mockResolvedValue([skill]);
  const el = await open();
  expect(el.querySelector("img")).toBeTruthy();
  await dom.click(el.querySelector("[data-retry]"));
  expect(el.querySelector('a[href^="/skills/skill/rain"]')).toBeTruthy();
});
test("示例只填入文案，不写画布也不自动生成", async () => {
  spyOn(service, "get").mockResolvedValue([]);
  const post = spyOn(service, "post").mockResolvedValue({});
  const el = await open("/skills/example/casting");
  const prompt = el.querySelector("blockquote")?.textContent;
  expect(prompt).toContain("围巾");
  await dom.click(el.querySelector("[data-use]"));
  expect(useComposerStore.getState().text).toBe(prompt!);
  expect(useComposerStore.getState().mode).toBe("image");
  expect(el.textContent).toContain("创作页");
  expect(post).not.toHaveBeenCalled();
});
test("已有创作草稿时只允许复制，不覆盖用户输入", async () => {
  spyOn(service, "get").mockResolvedValue([]);
  useComposerStore.setState({ text: "尚未完成的片段", mode: "video" });
  const el = await open("/skills/example/casting");
  expect(el.querySelector("[data-use]")).toBeNull();
  expect(el.textContent).toContain("复制提示词");
  expect(useComposerStore.getState().text).toBe("尚未完成的片段");
  expect(useComposerStore.getState().mode).toBe("video");
});

test("返回长列表时恢复滚动位置和焦点", async () => {
  spyOn(service, "get").mockResolvedValue([skill]);
  const el = await open();
  document.documentElement.scrollTop = 670;
  await dom.click(el.querySelector('a[href="/skills/skill/rain"]'));
  expect(document.documentElement.scrollTop).toBe(0);
  await dom.click(el.querySelector('a[href="/skills"]'));
  expect(document.documentElement.scrollTop).toBe(670);
  expect(document.activeElement).toBe(el.querySelector('a[href="/skills/skill/rain"]'));
});
test("推荐可循环浏览，搜索无结果时可恢复", async () => {
  spyOn(service, "get").mockResolvedValue([]);
  const el = await open();
  await dom.click(el.querySelector('[aria-label="上一个示例"]'));
  expect(el.querySelector("h2")?.textContent).toContain("沙丘");
  await dom.type(el.querySelector("input"), "none!");
  expect(el.textContent).toContain("没有匹配的结果");
  await dom.click(el.querySelector('[role="status"] button'));
  expect(el.querySelector("input")?.value).toBe("");
});
