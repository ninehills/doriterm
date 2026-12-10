import type { MenuItemConstructorOptions } from "electron";
import type { DesktopLocale } from "../shared/bridge.ts";

/** The part of Electron's context-menu params the menu depends on. */
export interface ContextTarget {
  readonly isEditable: boolean;
  readonly selectionText: string;
  readonly editFlags: { readonly canCut: boolean; readonly canCopy: boolean; readonly canPaste: boolean };
}

/**
 * The native right-click menu: Cut, Copy, Paste and Select All in a text field, Copy over selected text, and no menu
 * elsewhere. Roles carry the platform's labels, shortcuts and enabled state; Chinese overrides the labels so the menu
 * follows an in-app language switch even when the OS UI is English.
 */
export function contextMenuTemplate(target: ContextTarget, locale: DesktopLocale = "en"): MenuItemConstructorOptions[] {
  const zh = locale === "zh-CN";
  if (target.isEditable) {
    return [
      { role: "cut", ...(zh ? { label: "剪切" } : {}), enabled: target.editFlags.canCut },
      { role: "copy", ...(zh ? { label: "复制" } : {}), enabled: target.editFlags.canCopy },
      { role: "paste", ...(zh ? { label: "粘贴" } : {}), enabled: target.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", ...(zh ? { label: "全选" } : {}) },
    ];
  }
  return target.selectionText.trim() === "" ? [] : [{ role: "copy", ...(zh ? { label: "复制" } : {}) }];
}
