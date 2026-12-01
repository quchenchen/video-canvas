import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import type { DramaPresetAdminItem } from "@/api/admin/drama-preset/type";
import type { PresetDialog as PresetDialogType } from "@/pages/admin/drama-presets/preset-dialog";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import type { PresetGrid as PresetGridType } from "@/pages/admin/drama-presets/preset-grid";
import service from "@/utils/requests/service";

/**
 * 短剧预设卡片墙：每张卡自带名称、key、引用数，末尾一格是新建；
 * 卡片上只有编辑和启停，没有删除——预设下架靠停用，历史引用不能被切断。
 */

const item = (patch: Partial<DramaPresetAdminItem> = {}): DramaPresetAdminItem => ({
  id: 1,
  kind: "style",
  key: "anime_90s",
  name: "90年代日式动画",
  name_en: "90s Japanese anime",
  prompt: "以九十年代手绘赛璐璐动画呈现",
  prompt_en: "Hand-drawn cel animation with 90s TV anime look",
  category: "2d",
  preview_url: "/drama-styles/anime_90s.webp",
  sort_order: 0,
  enabled: true,
  is_builtin: true,
  project_count: 0,
  ...patch,
});

describe("短剧预设卡片墙", () => {
  let dom: DomEnv;
  let PresetGrid: typeof PresetGridType;
  let PresetDialog: typeof PresetDialogType;
  beforeAll(async () => {
    dom = await installDom();
    PresetGrid = (await import("@/pages/admin/drama-presets/preset-grid")).PresetGrid;
    PresetDialog = (await import("@/pages/admin/drama-presets/preset-dialog")).PresetDialog;
  });
  afterAll(() => dom.restore());

  test("画风弹窗的面板使用后台实色背景", async () => {
    const { unmount } = await dom.mount(
      <PresetDialog open kind="style" item={item()} onClose={() => {}} onSaved={() => {}} />,
    );
    try {
      const popup = dom.win.document.querySelector('[data-slot="dialog-content"]');
      expect(popup?.classList.contains("bg-popover")).toBe(true);
      expect(popup?.className).not.toContain("backdrop-blur");
    } finally {
      await unmount();
    }
  });

  test("编辑画风省去字段说明，仍显示预览图操作和锁定的标识", async () => {
    const { unmount } = await dom.mount(
      <PresetDialog open kind="style" item={item()} onClose={() => {}} onSaved={() => {}} />,
    );
    try {
      const popup = dom.win.document.querySelector('[data-slot="dialog-content"]');
      expect(popup?.textContent).not.toContain("替换图片");
      expect(popup?.textContent).not.toContain("保存时才会上传");
      expect(popup?.querySelector('button[aria-label="替换预览图"] img')?.getAttribute("src")).toBe(
        item().preview_url,
      );
      expect(popup?.querySelector<HTMLInputElement>("#preset-key")?.disabled).toBe(true);
      expect(popup?.textContent).not.toContain("key 创建后不可改");
      expect(popup?.textContent).not.toContain("正向的视觉描述");
      expect(popup?.textContent).not.toContain("640×400");
    } finally {
      await unmount();
    }
  });

  test("卡片显示画风分类与英文名，缺英文时标出来", async () => {
    const { container, unmount } = await dom.mount(
      <PresetGrid
        items={[item(), item({ id: 2, key: "no_en", name: "没英文", name_en: "", prompt_en: "" })]}
        kind="style"
        busyIds={new Set()}
        onReorder={() => {}}
        onToggle={() => {}}
        onEdit={() => {}}
        onNew={() => {}}
      />,
    );
    try {
      expect(container.textContent).toContain("2D");
      expect(container.textContent).toContain("90s Japanese anime");
      // 英文项目读不到 name_en / prompt_en 会退回中文：后台直接标出来，好补
      expect(container.textContent).toContain("缺英文名");
      expect(container.textContent).toContain("缺英文描述");
    } finally {
      await unmount();
    }
  });

  test("编辑画风：英文名称、英文描述与分类一起回填并提交", async () => {
    const put = spyOn(service, "put").mockResolvedValue(item() as never);
    const { unmount } = await dom.mount(
      <PresetDialog open kind="style" item={item()} onClose={() => {}} onSaved={() => {}} />,
    );
    try {
      const popup = dom.win.document.querySelector('[data-slot="dialog-content"]')!;
      const nameEN = popup.querySelector<HTMLInputElement>("#preset-name-en")!;
      const promptEN = popup.querySelector<HTMLTextAreaElement>("#preset-prompt-en")!;
      expect(nameEN.value).toBe("90s Japanese anime");
      expect(promptEN.value).toBe("Hand-drawn cel animation with 90s TV anime look");
      expect(popup.querySelector('[id="preset-category"]')?.textContent).toContain("2D");

      await dom.type(nameEN, "90s Anime");
      await dom.type(promptEN, "Cel animation, muted palette");
      await dom.click(popup.querySelector('[id="preset-category"]'));
      const art = [...dom.win.document.querySelectorAll('[role="option"]')].find(
        (node) => node.textContent === "艺术",
      );
      await dom.act(async () => {
        art?.dispatchEvent(new dom.win.PointerEvent("pointerdown", { bubbles: true }));
      });
      await dom.click(art);

      const save = [...popup.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "保存",
      );
      await dom.click(save);
      await dom.flush();
      expect(put.mock.calls[0]?.[0]).toBe("/admin/drama-presets/1");
      expect(put.mock.calls[0]?.[1]).toMatchObject({
        name: "90年代日式动画",
        name_en: "90s Anime",
        prompt_en: "Cel animation, muted palette",
        category: "art",
      });
    } finally {
      put.mockRestore();
      await unmount();
    }
  });

  test("同一个预览框选图、显示本地图片和重新选图", async () => {
    const { unmount } = await dom.mount(
      <PresetDialog open kind="style" item={null} onClose={() => {}} onSaved={() => {}} />,
    );
    const objectUrl = spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    try {
      const popup = dom.win.document.querySelector('[data-slot="dialog-content"]')!;
      const picker = popup.querySelector<HTMLInputElement>('input[type="file"]')!;
      const openPicker = spyOn(picker, "click").mockImplementation(() => {});
      const tile = popup.querySelector('button[aria-label="选择预览图"]');
      expect(tile).not.toBeNull();
      await dom.click(tile);
      expect(openPicker).toHaveBeenCalledTimes(1);

      const file = new dom.win.File(["preview"], "preview.png", { type: "image/png" });
      Object.defineProperty(picker, "files", { value: [file] });
      await dom.act(async () => {
        picker.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
      });
      expect(tile?.querySelector("img")?.getAttribute("src")).toBe("blob:preview");
      expect(tile?.getAttribute("aria-label")).toBe("替换预览图");
      await dom.click(tile);
      expect(openPicker).toHaveBeenCalledTimes(2);
    } finally {
      await unmount();
      objectUrl.mockRestore();
    }
  });

  test("每张卡都带名称、key 与引用数，末尾一格是新建", async () => {
    const m = await dom.mount(
      <PresetGrid
        items={[
          item({ id: 1, key: "anime_90s", name: "90年代日式动画", project_count: 3 }),
          item({ id: 2, key: "flat_2d", name: "二维扁平设计", prompt: "", project_count: 0 }),
        ]}
        kind="style"
        busyIds={new Set()}
        onReorder={() => {}}
        onToggle={() => {}}
        onEdit={() => {}}
        onNew={() => {}}
      />,
    );
    const text = m.container.textContent ?? "";
    expect(text).toContain("90年代日式动画");
    expect(text).toContain("anime_90s");
    expect(text).toContain("3 部短剧在用");
    expect(text).toContain("二维扁平设计");
    expect(text).toContain("暂无短剧使用");
    expect(text).toContain("新建画风");
    expect(m.container.querySelectorAll("img").length).toBe(2);
    await m.unmount();
  });

  test("卡片上没有删除：不管有没有短剧在用，都只给编辑和启用开关", async () => {
    const m = await dom.mount(
      <PresetGrid
        items={[item({ id: 1, project_count: 5 }), item({ id: 2, key: "flat_2d", name: "没用过" })]}
        kind="style"
        busyIds={new Set()}
        onReorder={() => {}}
        onToggle={() => {}}
        onEdit={() => {}}
        onNew={() => {}}
      />,
    );
    expect(m.container.querySelector("[aria-label=删除]")).toBeNull();
    expect(m.container.querySelectorAll("[aria-label=编辑]").length).toBe(2);
    expect(m.container.querySelectorAll("[role=switch]").length).toBe(2);
    await m.unmount();
  });

  test("停用的卡打「已停用」标；封面与铅笔都能打开编辑", async () => {
    const seen: string[] = [];
    const m = await dom.mount(
      <PresetGrid
        items={[item({ id: 7, enabled: false, project_count: 0 })]}
        kind="style"
        busyIds={new Set()}
        onReorder={() => {}}
        onToggle={() => {}}
        onEdit={() => seen.push("edit")}
        onNew={() => seen.push("new")}
      />,
    );
    expect(m.container.textContent).toContain("已停用");

    await dom.click(m.container.querySelector('[aria-label="编辑画风 90年代日式动画"]'));
    await dom.click(m.container.querySelector("[aria-label=编辑]"));
    [...m.container.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.includes("新建画风"))!
      .click();
    expect(seen).toEqual(["edit", "edit", "new"]);
    await m.unmount();
  });

  test("开关回调把整条预设交回去，由调用方按当前状态取反", async () => {
    const seen: number[] = [];
    const m = await dom.mount(
      <PresetGrid
        items={[item({ id: 9, enabled: true })]}
        kind="style"
        busyIds={new Set()}
        onReorder={() => {}}
        onToggle={(it) => seen.push(it.id)}
        onEdit={() => {}}
        onNew={() => {}}
      />,
    );
    m.container.querySelector<HTMLElement>("[role=switch]")!.click();
    expect(seen).toEqual([9]);
    await m.unmount();
  });
});
