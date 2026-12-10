import type { BaseWindow, BrowserWindow, MenuItemConstructorOptions } from "electron";
import type { DesktopLocale, DesktopPlatform } from "../shared/bridge.ts";
import { actionItem, SHELL_MENU_ACTIONS, shellMenu } from "./shell-menu.ts";

export const REPOSITORY_URL = "https://github.com/ninehills/doriterm";

const PALETTE = "app.palette";

/** The page's actions whose shortcuts the menus show: the Shell menu's and View's Command Palette. */
export const MENU_ACTIONS: ReadonlySet<string> = new Set([...SHELL_MENU_ACTIONS, PALETTE]);

export interface MenuOptions {
  readonly platform: DesktopPlatform;
  /** Active UI locale; defaults to `"en"`. */
  readonly locale?: DesktopLocale | undefined;
  readonly openExternal: (url: string) => void;
  readonly openSettings: () => void;
  /** The page's trigger per Shell menu action, as it last reported them; empty until it has. */
  readonly keys: ReadonlyMap<string, string>;
  readonly runAction: (action: string) => void;
  /** Check for Updates; absent where there is no updater (a checkout or an unpackaged build). */
  readonly checkForUpdates?: (() => void) | undefined;
}

/** Dialog title for choosing herdr-core's `hc` executable, localized for the active desktop locale. */
export function chooseHcDialogTitle(locale: DesktopLocale = "en"): string {
  return locale === "zh-CN" ? "选择 herdr-core 的 hc 可执行文件" : "Choose herdr-core's hc";
}

const updateItem = (check: (() => void) | undefined, zh: boolean): MenuItemConstructorOptions[] =>
  check === undefined ? [] : [{ label: zh ? "检查更新…" : "Check for Updates…", click: check }];

/**
 * The macOS app menu in its standard order, with Settings… after About. The page's keymap owns Cmd+, (it also closes
 * Settings), so the item shows the shortcut without registering it and never runs twice for one key press.
 */
function appMenu(openSettings: () => void, check: (() => void) | undefined, zh: boolean): MenuItemConstructorOptions {
  return {
    role: "appMenu",
    submenu: [
      zh ? { role: "about", label: "关于 Doriterm" } : { role: "about" },
      ...updateItem(check, zh),
      { type: "separator" },
      {
        label: zh ? "设置…" : "Settings…",
        accelerator: "CommandOrControl+,",
        registerAccelerator: false,
        click: openSettings,
      },
      { type: "separator" },
      zh ? { role: "services", label: "服务" } : { role: "services" },
      { type: "separator" },
      zh ? { role: "hide", label: "隐藏 Doriterm" } : { role: "hide" },
      zh ? { role: "hideOthers", label: "隐藏其他" } : { role: "hideOthers" },
      zh ? { role: "unhide", label: "全部显示" } : { role: "unhide" },
      { type: "separator" },
      zh ? { role: "quit", label: "退出 Doriterm" } : { role: "quit" },
    ],
  };
}

/**
 * macOS File menu: Close Window has no key. Cmd+W and Cmd+Shift+W belong to the page, which closes the tab and the
 * focused pane with them as herdr-app does, or Settings, and closes the window only when there is nothing else to close.
 */
function fileMenu(mac: boolean, zh: boolean): MenuItemConstructorOptions {
  if (mac) {
    return {
      label: zh ? "文件" : "File",
      submenu: [{ label: zh ? "关闭窗口" : "Close Window", click: (_item, window) => window?.close() }],
    };
  }
  return zh ? { role: "fileMenu", label: "文件", submenu: [{ role: "quit", label: "退出" }] } : { role: "fileMenu" };
}

function editMenu(zh: boolean): MenuItemConstructorOptions {
  if (!zh) return { role: "editMenu" };
  return {
    role: "editMenu",
    label: "编辑",
    submenu: [
      { role: "undo", label: "撤销" },
      { role: "redo", label: "重做" },
      { type: "separator" },
      { role: "cut", label: "剪切" },
      { role: "copy", label: "复制" },
      { role: "paste", label: "粘贴" },
      { role: "delete", label: "删除" },
      { type: "separator" },
      { role: "selectAll", label: "全选" },
    ],
  };
}

function windowMenu(mac: boolean, zh: boolean): MenuItemConstructorOptions {
  if (!zh) return { role: "windowMenu" };
  return {
    role: "windowMenu",
    label: "窗口",
    submenu: [
      { role: "minimize", label: "最小化" },
      { role: "zoom", label: "缩放" },
      ...(mac
        ? ([{ type: "separator" }, { role: "front", label: "前置全部窗口" }] as const)
        : ([{ role: "close", label: "关闭" }] as const)),
    ],
  };
}

const hasPage = (window: BaseWindow | undefined): window is BrowserWindow =>
  window !== undefined && "webContents" in window;

/**
 * The standard View menu, except that in place of page zoom it sizes the terminal text, as Ghostty and herdr-app do: the
 * items run the page's own text-size actions and show their shortcuts without registering them, since the page's keymap
 * owns those keys. The window itself is never zoomed, so the chrome keeps its size beside the window buttons (#388).
 * Command Palette opens the page's palette and shows the page's current shortcut for it, as the Shell menu's items do.
 */
function viewMenu({ platform, keys, runAction }: MenuOptions, zh: boolean): MenuItemConstructorOptions {
  const textItem = (id: string, label: string, accelerator: string, action: string): MenuItemConstructorOptions => ({
    id,
    label,
    accelerator,
    registerAccelerator: false,
    click: () => runAction(action),
  });
  return {
    label: zh ? "视图" : "View",
    submenu: [
      actionItem(platform, keys, runAction)([PALETTE, zh ? "命令面板…" : "Command Palette…"]),
      { type: "separator" },
      zh ? { role: "reload", label: "重新加载" } : { role: "reload" },
      // No key: Cmd+Shift+R (Ctrl+Shift+R) renames the tab in the page (#702), so the menu must not take it first.
      {
        label: zh ? "强制重新加载" : "Force Reload",
        click: (_item, window) => {
          if (hasPage(window)) window.webContents.reloadIgnoringCache();
        },
      },
      zh ? { role: "toggleDevTools", label: "切换开发者工具" } : { role: "toggleDevTools" },
      { type: "separator" },
      textItem("font-size-reset", zh ? "默认文字大小" : "Default Text Size", "CommandOrControl+0", "app.zoom_reset"),
      textItem("font-size-increase", zh ? "放大文字" : "Bigger Text", "CommandOrControl+Plus", "app.zoom_in"),
      textItem("font-size-decrease", zh ? "缩小文字" : "Smaller Text", "CommandOrControl+-", "app.zoom_out"),
      { type: "separator" },
      zh ? { role: "togglefullscreen", label: "切换全屏" } : { role: "togglefullscreen" },
    ],
  };
}

/** Standard roles carry the platform's own labels and keyboard shortcuts; Chinese overrides labels so in-app switching applies immediately. */
export function menuTemplate(options: MenuOptions): MenuItemConstructorOptions[] {
  const mac = options.platform === "darwin";
  const locale = options.locale ?? "en";
  const zh = locale === "zh-CN";
  const common: MenuItemConstructorOptions[] = [
    fileMenu(mac, zh),
    editMenu(zh),
    shellMenu(options.platform, options.keys, options.runAction, locale),
    viewMenu(options, zh),
    windowMenu(mac, zh),
    {
      role: "help",
      ...(zh ? { label: "帮助" } : {}),
      submenu: [
        {
          label: zh ? "GitHub 上的 Doriterm" : "Doriterm on GitHub",
          click: () => options.openExternal(REPOSITORY_URL),
        },
        ...(mac ? [] : updateItem(options.checkForUpdates, zh)),
      ],
    },
  ];
  return mac ? [appMenu(options.openSettings, options.checkForUpdates, zh), ...common] : common;
}
