import type { DramaPresetAdminItem, DramaPresetKind } from "@/api/admin/drama-preset/type";

/** 名称上限（与后端 maxDramaPresetNameRunes 一致） */
export const PRESET_NAME_MAX = 64;
/** 英文名称上限（与表里的列宽、后端 maxDramaPresetNameENRunes 一致） */
export const PRESET_NAME_EN_MAX = 128;
/** 画风描述上限（与「自定义画风」同一个上限） */
export const PRESET_PROMPT_MAX = 500;
/** 英文画风描述上限：同一段意思按字母写比中文长一倍，后端单独放宽到这里 */
export const PRESET_PROMPT_EN_MAX = 1000;

/**
 * 画风分类：与开拍设置里画风选择器的分类页签同一套；空串是「未分类」，只出现在「全部」里。
 * 值必须和后端 dramaPresetCategories 一致。
 */
export const PRESET_CATEGORIES: { value: string; label: string }[] = [
  { value: "", label: "未分类" },
  { value: "live", label: "真人" },
  { value: "3d", label: "3D" },
  { value: "2d", label: "2D" },
  { value: "art", label: "艺术" },
];

/** 分类的显示名，认不出按未分类 */
export const categoryLabel = (category: string): string =>
  PRESET_CATEGORIES.find((item) => item.value === category)?.label ?? "未分类";
/** key 的合法字符集与长度，与后端 dramaPresetKeyPattern 一致 */
const KEY_PATTERN = /^[a-z0-9_]{1,32}$/;

/** 「自定义画风」的哨兵值，预设里不能出现 */
const RESERVED_KEY = "custom";

/** 名称按字符数（不是字节数）计，中文与英文一样长 */
export const charCount = (text: string) => [...text].length;

/** 预设种类的中文名 */
export const KIND_LABEL: Record<DramaPresetKind, string> = {
  genre: "题材",
  style: "画风",
};

/** 新建 / 编辑弹窗的表单状态 */
export interface PresetForm {
  key: string;
  name: string;
  nameEn: string;
  prompt: string;
  promptEn: string;
  category: string;
  previewUrl: string;
  enabled: boolean;
}

/** 从列表项回填表单 */
export const formFromItem = (item: DramaPresetAdminItem): PresetForm => ({
  key: item.key,
  name: item.name,
  // 三个英文字段是后加的：老版本接口不返回时按空串处理，避免表单在灰度期直接崩
  nameEn: item.name_en ?? "",
  prompt: item.prompt,
  promptEn: item.prompt_en ?? "",
  category: item.category ?? "",
  previewUrl: item.preview_url,
  enabled: item.enabled,
});

/** 新建时的空表单（默认启用：新加的条目通常希望立即可选） */
export const emptyPresetForm = (): PresetForm => ({
  key: "",
  name: "",
  nameEn: "",
  prompt: "",
  promptEn: "",
  category: "",
  previewUrl: "",
  enabled: true,
});

/** 字段错误：键是字段名，值是给用户看的说明 */
export type PresetFormErrors = Partial<
  Record<"key" | "name" | "nameEn" | "prompt" | "promptEn" | "category" | "previewUrl", string>
>;

/**
 * 按和后端相同的规则校验表单，返回的错误显示在对应字段下面。
 * @param form 表单值
 * @param kind 题材 / 画风（题材没有描述与预览图）
 * @param editing 是否在编辑已有条目（key 只读，不再校验）
 */
export const validatePresetForm = (
  form: PresetForm,
  kind: DramaPresetKind,
  editing: boolean,
): PresetFormErrors => {
  const errors: PresetFormErrors = {};

  if (!editing) {
    const key = form.key.trim();
    if (!KEY_PATTERN.test(key)) {
      errors.key = "只能用小写字母、数字和下划线，1–32 位";
    } else if (key === RESERVED_KEY) {
      errors.key = "custom 是自定义画风的保留值，换一个";
    }
  }

  const name = form.name.trim();
  if (charCount(name) < 1 || charCount(name) > PRESET_NAME_MAX) {
    errors.name = `名称需要 1–${PRESET_NAME_MAX} 个字`;
  }

  // 英文名可以留空：为空时英文成片项目沿用中文名
  if (charCount(form.nameEn.trim()) > PRESET_NAME_EN_MAX) {
    errors.nameEn = `英文名称最多 ${PRESET_NAME_EN_MAX} 个字符`;
  }

  if (kind === "style") {
    if (charCount(form.prompt.trim()) > PRESET_PROMPT_MAX) {
      errors.prompt = `画风描述最多 ${PRESET_PROMPT_MAX} 个字`;
    }
    if (charCount(form.promptEn.trim()) > PRESET_PROMPT_EN_MAX) {
      errors.promptEn = `英文画风描述最多 ${PRESET_PROMPT_EN_MAX} 个字符`;
    }
    if (!PRESET_CATEGORIES.some((item) => item.value === form.category)) {
      errors.category = "分类只能是真人 / 3D / 2D / 艺术，或者留空";
    }
    const url = form.previewUrl.trim();
    if (url && !/^(\/|https?:\/\/)/.test(url)) {
      errors.previewUrl = "预览图地址必须是站内路径或 http(s) 地址";
    }
  }

  return errors;
};

/**
 * 预览图文件的本地校验：类型与大小在提交前先拦一道，免得白等一次上传。
 * 后端还会按 magic bytes 复核，这里的类型判断只用于即时提示。
 */
export const validatePreviewFile = (file: File): string | null => {
  const allowed = ["image/webp", "image/png", "image/jpeg"];
  if (!allowed.includes(file.type)) return "只支持 WebP / PNG / JPEG";
  if (file.size > 2 * 1024 * 1024) return "图片不能超过 2MB";
  return null;
};
