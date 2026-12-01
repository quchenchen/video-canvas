import { describe, expect, test } from "bun:test";

import type { DramaPresetAdminItem } from "@/api/admin/drama-preset/type";
import {
  PRESET_NAME_EN_MAX,
  PRESET_PROMPT_EN_MAX,
  categoryLabel,
  emptyPresetForm,
  formFromItem,
  validatePresetForm,
} from "@/utils/admin/drama-preset";

/**
 * 后台题材 / 画风的表单规则：英文名与英文描述可以留空（留空时英文项目退回中文），
 * 分类只认四个值；上限要和后端 maxDramaPresetNameENRunes / maxDramaPresetPromptENRunes 一致。
 */

const item = (patch: Partial<DramaPresetAdminItem> = {}): DramaPresetAdminItem =>
  ({
    id: 1,
    kind: "style",
    key: "ink",
    name: "水墨",
    name_en: "Ink Wash",
    prompt: "宣纸颗粒",
    prompt_en: "Rice-paper grain",
    category: "art",
    preview_url: "",
    sort_order: 0,
    enabled: true,
    is_builtin: true,
    project_count: 0,
    ...patch,
  }) as DramaPresetAdminItem;

describe("后台预设表单：英文字段", () => {
  test("回填三个英文字段；老接口不返回时按空串处理", () => {
    expect(formFromItem(item())).toMatchObject({
      nameEn: "Ink Wash",
      promptEn: "Rice-paper grain",
      category: "art",
    });
    const legacy = { ...item(), name_en: undefined, prompt_en: undefined, category: undefined };
    expect(formFromItem(legacy as never)).toMatchObject({
      nameEn: "",
      promptEn: "",
      category: "",
    });
  });

  test("英文名与英文描述可以留空：英文项目会退回中文那份", () => {
    const errors = validatePresetForm(
      { ...emptyPresetForm(), key: "ink", name: "水墨", category: "" },
      "style",
      false,
    );
    expect(errors).toEqual({});
  });

  test("超长英文名 / 英文描述报错，上限与后端一致", () => {
    const form = {
      ...emptyPresetForm(),
      key: "ink",
      name: "水墨",
      nameEn: "a".repeat(PRESET_NAME_EN_MAX + 1),
      promptEn: "b".repeat(PRESET_PROMPT_EN_MAX + 1),
    };
    const errors = validatePresetForm(form, "style", false);
    expect(errors.nameEn).toContain(String(PRESET_NAME_EN_MAX));
    expect(errors.promptEn).toContain(String(PRESET_PROMPT_EN_MAX));
  });

  test("分类只认未分类 / 真人 / 3D / 2D / 艺术", () => {
    const form = { ...emptyPresetForm(), key: "ink", name: "水墨", category: "documentary" };
    expect(validatePresetForm(form, "style", false).category).toBeTruthy();
    expect(validatePresetForm({ ...form, category: "live" }, "style", false)).toEqual({});
  });

  test("分类标签：空串显示未分类，认不出也按未分类", () => {
    expect(categoryLabel("")).toBe("未分类");
    expect(categoryLabel("3d")).toBe("3D");
    expect(categoryLabel("nope")).toBe("未分类");
  });
});
