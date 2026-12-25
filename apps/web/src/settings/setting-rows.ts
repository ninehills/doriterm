import { t } from "@doriface/ui";
import { KEYS } from "../ghostty/keys.ts";
import type { SectionId } from "./settings-sections.tsx";

/**
 * One setting a search can land on (#1528): the words its row shows, the section that holds it, and the stable anchor
 * id that locates the drawn row regardless of active locale.
 */
export interface SettingHit {
  readonly section: SectionId;
  readonly title: string;
  readonly detail: string;
  readonly anchor: string;
  readonly words: readonly string[];
}

const row = (
  section: SectionId,
  anchor: string,
  title: string,
  detail: string,
  words: readonly string[] = [],
): SettingHit => ({
  section,
  anchor,
  title,
  detail,
  words,
});

/** The id of this machine's row in Machines, which carries its agent skill line and Install or Update. */
export const AGENT_SKILL_ROW = "machines-agent-skill";

const TERMINAL_GROUP_WORDS: Readonly<Record<string, readonly string[]>> = {
  font: ["字体", "字号", "连字", "行高"],
  cursor: ["光标", "闪烁"],
  colors: ["颜色", "配色", "调色板", "背景", "前景", "不透明度"],
  spacing: ["间距", "内边距", "分屏"],
  behavior: ["行为", "滚动", "回滚", "复制", "粘贴", "关闭确认", "剪贴板"],
};

/** The rows each section draws, in English source keys with bilingual search words and explicit stable anchors. */
const ROWS: readonly SettingHit[] = [
  row("general", "setting-language", "Language", "Choose the interface language", [
    "language",
    "locale",
    "chinese",
    "english",
    "system",
    "语言",
    "界面语言",
    "中文",
    "简体中文",
    "英文",
    "跟随系统",
  ]),
  row("general", "keep-awake", "Keep the screen awake", "While a terminal is open", [
    "screen",
    "sleep",
    "wake lock",
    "屏幕",
    "常亮",
    "唤醒",
    "休眠",
  ]),
  row("general", "setting-background", "Keep running in the background", "Stay connected after closing the window", [
    "background",
    "dock",
    "menu bar",
    "后台",
    "后台运行",
    "托盘",
  ]),
  row("general", "setting-native-surfaces", "Draw omo natively", "Shows omo's conversation as native text and panels", [
    "omo",
    "native",
    "surface",
    "panels",
    "dsp",
    "原生",
    "面板",
  ]),
  row("general", "setting-install", "Install Doriterm", "As an app on this device", [
    "install",
    "app",
    "pwa",
    "安装",
    "应用",
  ]),
  row("general", "setting-install", "Add to Home Screen", "As an app on this phone", [
    "install",
    "home screen",
    "app",
    "主屏幕",
    "安装",
  ]),
  row("general", "setting-storage", "Storage", "How this browser keeps keys and pairings", [
    "storage",
    "persist",
    "存储",
    "持久化",
  ]),
  row("general", "setting-update-channel", "Update channel", "Stable or beta desktop updates", [
    "update",
    "channel",
    "stable",
    "beta",
    "更新",
    "更新通道",
    "检查更新",
  ]),
  row(
    "general",
    "setting-auto-install",
    "Install updates automatically",
    "Restart into downloaded updates while away",
    ["auto", "automatic", "update", "install", "idle", "自动更新", "自动安装", "更新"],
  ),
  row("general", "setting-core-update", "herdr-core", "Check for and install newer herdr-core on this computer", [
    "herdr-core",
    "core",
    "update",
    "kernel",
    "内核",
    "更新",
  ]),
  row("general", "setting-guide", "Getting started", "The first-run guide", ["guide", "tour", "引导", "入门", "新手"]),
  row("general", "setting-timings", "Timings on this device", "How long taps, terminals and loads took here", [
    "timings",
    "performance",
    "speed",
    "perf",
    "性能",
    "耗时",
    "诊断",
  ]),
  row("general", "setting-build", "Build", "App version and commit", ["build", "version", "about", "版本", "关于"]),
  row("appearance", "setting-appearance-mode", "Appearance", "Theme: dark, light or the system's", [
    "theme",
    "dark",
    "light",
    "night",
    "day",
    "主题",
    "外观",
    "深色",
    "浅色",
    "暗黑",
    "跟随系统",
  ]),
  row("appearance", "setting-appearance-terminal", "Terminal", "Keep the terminals dark while the app is light", [
    "terminal theme",
    "always dark",
    "match app",
    "nord",
    "终端主题",
    "始终深色",
  ]),
  row("appearance", "setting-appearance-density", "Density", "How much room the rows take", [
    "compact",
    "spacing",
    "密度",
    "紧凑",
    "舒适",
    "宽松",
  ]),
  row(
    "appearance",
    "setting-appearance-window-opacity",
    "Window opacity",
    "How much the workspace covers the system material behind the window",
    ["opacity", "window", "transparency", "material", "vibrancy", "不透明度", "透明度", "窗口透明"],
  ),
  row("appearance", "setting-appearance-animation", "Animation", "Motion speed and reduced motion", [
    "animation",
    "motion",
    "snappy",
    "natural",
    "动画",
    "动效",
  ]),
  row("appearance", "setting-appearance-text-size", "Text size", "The interface's text size", [
    "font size",
    "zoom",
    "字号",
    "字体大小",
    "缩放",
  ]),
  row(
    "appearance",
    "setting-appearance-wordmark",
    "Show app name",
    "Show Doriterm beside the icon in the workspace sidebar",
    ["doriterm", "wordmark", "logo", "app name", "brand", "sidebar", "title bar", "titlebar", "应用名", "侧边栏"],
  ),
  row("appearance", "setting-appearance-import", "Import a herdr-app theme", "From a theme file", [
    "theme",
    "herdr-app theme",
    "import",
    "导入主题",
    "主题文件",
  ]),
  row(
    "terminal",
    "setting-predict-typing",
    "Show typing before the host echoes it",
    "Predictive typing on slow links",
    ["predict", "local echo", "latency", "typing", "预测", "预测输入", "本地回显", "延迟", "打字"],
  ),
  row(
    "terminal",
    "terminal-lineloading-limit",
    "Line loading limit",
    "Maximum scrollback lines loaded at once per batch when opening a terminal",
    ["lineloading-limit", "scrollback", "history", "batch", "行加载", "回滚", "历史行"],
  ),
  row("device", "setting-pair-device", "Pair a device", "Pair a phone or computer with this host", [
    "pair a device",
    "pair",
    "phone",
    "qr",
    "配对",
    "配对设备",
    "二维码",
  ]),
  row("device", "setting-relay", "Relay", "The relay this app connects through", [
    "relay",
    "self-hosted",
    "中继",
    "中继服务器",
    "连接",
  ]),
  row("device", "setting-connect-through", "Connect through", "Relay or loopback", [
    "loopback",
    "route",
    "连接方式",
    "回环",
    "路由",
  ]),
  row("machines", AGENT_SKILL_ROW, "Agent skill", "Install the Doriterm skill for Claude Code, Codex and OpenCode", [
    "skill",
    "agent skill",
    "claude",
    "codex",
    "opencode",
    "技能",
    "代理技能",
  ]),
  row("machines", "setting-pair-invite", "Open an invite on your host", "One command on the host", [
    "invite",
    "pair",
    "join",
    "邀请",
    "入网",
    "命令",
  ]),
  row("machines", "setting-pair-join", "Join from the other computer", "With the invite", [
    "join",
    "pair",
    "加入",
    "集群",
    "机器",
  ]),
  row("machines", "setting-pair-phone", "A phone that uses one host only", "Pair a phone", [
    "phone",
    "pair",
    "qr",
    "手机",
    "配对",
  ]),
  row("mcp", "setting-remote-mcp-url", "Remote Cluster MCP", "Self-hosted OAuth 2.1 endpoint for AI assistants", [
    "mcp",
    "remote",
    "oauth",
    "chatgpt",
    "gemini",
    "claude",
    "cursor",
    "antigravity",
    "远程",
    "集群",
    "授权",
  ]),
  row("mcp", "setting-local-mcp", "Local Host MCP", "Local stdio MCP clients on this computer", [
    "mcp",
    "local",
    "stdio",
    "mcp clients",
    "本地",
    "客户端",
  ]),
  row("keybindings", "setting-keybindings-import", "Import keybinds…", "From a Ghostty config", [
    "keybinds",
    "keybindings",
    "import",
    "ghostty",
    "快捷键",
    "导入快捷键",
    "键位",
  ]),
  row("keyboard", "setting-keybar-list", "In the bar", "The keys on the phone's key bar, in order", [
    "keys",
    "key bar",
    "keys bar",
    "extra keys",
    "phone keys",
    "按键栏",
    "扩展键",
    "触屏按键",
  ]),
  row("keyboard", "setting-keybar-add", "Add keys", "Keys to put in the bar", ["add keys", "more keys", "添加按键"]),
  row("keyboard", "setting-keybar-packs", "Packs", "Shortcut packs for the key bar", [
    "packs",
    "ctrl chords",
    "按键包",
    "组合键",
  ]),
  row("keyboard", "setting-keybar-custom", "Your keys", "Keys you made", ["custom keys", "your keys", "自定义按键"]),
  row("voice", "voice-language", "Languages", "The languages dictation listens for", [
    "dictation",
    "speech",
    "language",
    "语音",
    "听写",
    "语言",
  ]),
  row("voice", "voice-engine", "Speech engine", "Where dictation runs", [
    "dictation",
    "dictate",
    "microphone",
    "soniox",
    "语音引擎",
    "麦克风",
    "识别",
  ]),
  row("links", "setting-link-web", "Web links", "Where http and https links open", [
    "link",
    "url",
    "browser",
    "open",
    "hyperlink",
    "链接",
    "网页链接",
    "浏览器",
  ]),
  row("links", "setting-link-file", "File paths", "Where file paths open", [
    "file",
    "path",
    "viewer",
    "image",
    "pdf",
    "文件",
    "路径",
    "文件路径",
  ]),
  row("links", "setting-link-email", "Email addresses", "Where mailto links open", [
    "mail",
    "mailto",
    "email",
    "link",
    "邮箱",
    "邮件",
  ]),
  row(
    "notifications",
    "setting-notifications-toggle",
    "Notifications on this device",
    "Alerts when an agent needs you",
    ["alerts", "push", "通知", "推送", "提醒"],
  ),
  row("notifications", "setting-notifications-test", "Send a test notification", "Check that alerts arrive", [
    "test",
    "alerts",
    "push",
    "测试通知",
    "通知测试",
  ]),
  row("privacy", "setting-privacy-analytics", "Usage analytics", "Anonymous app and connection events over OTLP", [
    "telemetry",
    "analytics",
    "otlp",
    "diagnostics",
    "privacy",
    "遥测",
    "分析",
    "使用分析",
    "隐私",
  ]),
  row("privacy", "setting-privacy-crash", "Crash reports", "Error and crash diagnostics only", [
    "crash",
    "errors",
    "sentry",
    "diagnostics",
    "privacy",
    "崩溃",
    "崩溃报告",
    "错误报告",
  ]),
  row(
    "privacy",
    "setting-privacy-opt-out",
    "Turn off all telemetry",
    "Disable usage analytics and crash reports at once",
    ["opt out", "disable", "telemetry", "privacy", "关闭遥测", "全部关闭"],
  ),
  row(
    "privacy",
    "setting-privacy-delete",
    "Delete my telemetry data",
    "Clear local queue and request collector erasure",
    ["forget", "erase", "delete", "telemetry", "privacy", "删除数据", "清除遥测"],
  ),
];

const TERMINAL_ROWS: readonly SettingHit[] = KEYS.map((def) => ({
  section: "terminal",
  title: def.label ?? def.key,
  detail: def.description,
  anchor: `terminal-${def.key}`,
  words: [def.key, ...(TERMINAL_GROUP_WORDS[def.group] ?? [])],
}));

const ALL: readonly SettingHit[] = [...ROWS, ...TERMINAL_ROWS];

const holds = (hit: SettingHit, wanted: string): boolean =>
  hit.title.toLowerCase().includes(wanted) ||
  t(hit.title).toLowerCase().includes(wanted) ||
  hit.detail.toLowerCase().includes(wanted) ||
  t(hit.detail).toLowerCase().includes(wanted) ||
  hit.words.some((word) => word.toLowerCase().includes(wanted));

/** The settings whose English/translated title, description or bilingual words hold the query; none for an empty query. */
export function matchSettings(query: string): readonly SettingHit[] {
  const wanted = query.trim().toLowerCase();
  return wanted === "" ? [] : ALL.filter((hit) => holds(hit, wanted));
}
