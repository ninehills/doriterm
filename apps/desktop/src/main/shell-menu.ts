import type { MenuItemConstructorOptions } from "electron";
import type { DesktopLocale, DesktopPlatform } from "../shared/bridge.ts";

/** The page's actions the Shell menu lists, in its order; a null entry is a separator, a list a submenu. */
const ITEMS: readonly (readonly [string, string] | null | readonly [string, readonly (readonly [string, string])[]])[] =
  [
    ["tab.new", "New Tab"],
    ["app.open_file", "Open File"],
    ["app.open_browser", "Open Browser"],
    ["tab.rename", "Rename Tab…"],
    null,
    ["pane.split:right", "Split Right"],
    ["pane.split:down", "Split Down"],
    null,
    [
      "Select Pane",
      [
        ["pane.go:left", "Left"],
        ["pane.go:right", "Right"],
        ["pane.go:up", "Up"],
        ["pane.go:down", "Down"],
      ],
    ],
    [
      "Swap Pane",
      [
        ["pane.swap:left", "Left"],
        ["pane.swap:right", "Right"],
        ["pane.swap:up", "Up"],
        ["pane.swap:down", "Down"],
      ],
    ],
    [
      "Resize Pane",
      [
        ["pane.resize:left", "Move Edge Left"],
        ["pane.resize:right", "Move Edge Right"],
        ["pane.resize:up", "Move Edge Up"],
        ["pane.resize:down", "Move Edge Down"],
      ],
    ],
    ["pane.equalize", "Equalize Panes"],
    ["pane.zoom", "Zoom Pane"],
    null,
    ["pane.close", "Close Pane"],
    ["tab.close", "Close Tab"],
    null,
    ["Select Space", Array.from({ length: 9 }, (_, index) => [`space.select:${index + 1}`, `${index + 1}`] as const)],
    ["space.prev", "Previous Space"],
    ["space.next", "Next Space"],
    ["space.new", "New Space"],
  ];

export const SHELL_MENU_ACTIONS: ReadonlySet<string> = new Set(
  ITEMS.flatMap((item) => (item === null ? [] : typeof item[1] === "string" ? [item[0]] : item[1].map(([id]) => id))),
);

const KEYS: Readonly<Record<string, string>> = {
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  enter: "Return",
  tab: "Tab",
  escape: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  page_up: "PageUp",
  page_down: "PageDown",
  space: "Space",
};

/**
 * A trigger in the page's Ghostty syntax (`super+shift+d`) as an Electron accelerator (`Command+Shift+D`), or
 * undefined when Electron has no name for its key. The menu only shows it: the page's keymap handles the key.
 */
export function acceleratorOf(trigger: string, platform: DesktopPlatform): string | undefined {
  const parts = trigger.split("+");
  const key = parts.at(-1) ?? "";
  const mods = parts.slice(0, -1).map((mod) => {
    if (mod === "super") return platform === "darwin" ? "Command" : "Super";
    if (mod === "ctrl") return "Ctrl";
    if (mod === "alt") return platform === "darwin" ? "Option" : "Alt";
    return mod === "shift" ? "Shift" : undefined;
  });
  const name = KEYS[key] ?? (/^(?:[a-z0-9]|f\d{1,2}|[=\-[\];',./`\\])$/.test(key) ? key.toUpperCase() : undefined);
  if (name === undefined || mods.some((mod) => mod === undefined)) return undefined;
  return [...mods, name].join("+");
}

/** An item that runs the page's action `id` and shows the page's current shortcut for it without registering it. */
export function actionItem(
  platform: DesktopPlatform,
  keys: ReadonlyMap<string, string>,
  run: (action: string) => void,
): (entry: readonly [string, string]) => MenuItemConstructorOptions {
  return ([id, label]) => {
    const trigger = keys.get(id);
    const accelerator = trigger === undefined ? undefined : acceleratorOf(trigger, platform);
    return accelerator === undefined
      ? { label, click: () => run(id) }
      : { label, accelerator, registerAccelerator: false, click: () => run(id) };
  };
}

const ZH_ACTION_LABELS: Readonly<Record<string, string>> = {
  "tab.new": "新建标签页",
  "app.open_file": "打开文件",
  "app.open_browser": "打开浏览器",
  "tab.rename": "重命名标签页…",
  "pane.split:right": "向右分屏",
  "pane.split:down": "向下分屏",
  "pane.go:left": "向左",
  "pane.go:right": "向右",
  "pane.go:up": "向上",
  "pane.go:down": "向下",
  "pane.swap:left": "向左",
  "pane.swap:right": "向右",
  "pane.swap:up": "向上",
  "pane.swap:down": "向下",
  "pane.resize:left": "向左移动边界",
  "pane.resize:right": "向右移动边界",
  "pane.resize:up": "向上移动边界",
  "pane.resize:down": "向下移动边界",
  "pane.equalize": "均分窗格",
  "pane.zoom": "最大化窗格",
  "pane.close": "关闭窗格",
  "tab.close": "关闭标签页",
  "space.prev": "上一个空间",
  "space.next": "下一个空间",
  "space.new": "新建空间",
};

const ZH_SUBMENU_LABELS: Readonly<Record<string, string>> = {
  "Select Pane": "选择窗格",
  "Swap Pane": "交换窗格",
  "Resize Pane": "调整窗格大小",
  "Select Space": "选择空间",
};

/** The Shell menu: what the page can do with tabs and panes, each item showing its current shortcut. */
export function shellMenu(
  platform: DesktopPlatform,
  keys: ReadonlyMap<string, string>,
  run: (action: string) => void,
  locale: DesktopLocale = "en",
): MenuItemConstructorOptions {
  const item = actionItem(platform, keys, run);
  const zh = locale === "zh-CN";
  const localizeAction = ([id, label]: readonly [string, string]): readonly [string, string] => [
    id,
    zh ? (ZH_ACTION_LABELS[id] ?? label) : label,
  ];
  return {
    label: zh ? "终端" : "Shell",
    submenu: ITEMS.map((entry): MenuItemConstructorOptions => {
      if (entry === null) return { type: "separator" };
      const [first, rest] = entry;
      if (typeof rest === "string") return item(localizeAction([first, rest]));
      return {
        label: zh ? (ZH_SUBMENU_LABELS[first] ?? first) : first,
        submenu: rest.map((sub) => item(localizeAction(sub))),
      };
    }),
  };
}
