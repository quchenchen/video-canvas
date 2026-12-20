// 导演台键盘事件目标判定：编辑器快捷键与自由相机共用，标签页/浮层/抽屉/菜单里的方向键交给控件自己。
import { MENU_ATTR } from "./view-mode-switch";

/** 键盘事件落在这些元素上时交给它们自己（打字、选下拉、标签/分隔条、浮层、抽屉、菜单） */
const KEYBOARD_EXCLUSIONS = `input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true], [role=separator], [role=tab], [data-director-overlay], [data-slot="sheet-content"], [data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [role=listbox], [${MENU_ATTR}]`;

/**
 * 判断键盘事件目标是否属于需要排除的控件：是则编辑器快捷键和自由相机都不应处理。
 * @param target 键盘事件目标
 * @returns 是否交给控件自己处理
 */
export function isDirectorTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest(KEYBOARD_EXCLUSIONS);
}
