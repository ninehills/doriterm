import {
  Bell,
  Keyboard,
  Link,
  Mic,
  MonitorSmartphone,
  Network,
  Palette,
  PanelBottom,
  Plug,
  Shield,
  SlidersHorizontal,
  SquareTerminal,
} from "lucide-react";

/**
 * Settings' sections in the order the navigation lists them, under the caption of their group (4 groups x 12 pages):
 * the phone's first screen and the side navigation draw the same groups. `tile` colours the icon's tile under a coarse
 * pointer; a fine one draws the icon bare, as the Herdr desktop app does.
 */
export const SECTIONS = [
  {
    id: "general",
    label: "General",
    group: "General",
    tile: "coarse:bg-(--avatar-blue)",
    icon: <SlidersHorizontal />,
  },
  { id: "appearance", label: "Appearance", group: "General", tile: "coarse:bg-(--avatar-violet)", icon: <Palette /> },
  { id: "terminal", label: "Terminal", group: "General", tile: "coarse:bg-dim", icon: <SquareTerminal /> },
  {
    id: "device",
    label: "Connection",
    group: "Network",
    tile: "coarse:bg-(--avatar-blue)",
    icon: <MonitorSmartphone />,
  },
  { id: "machines", label: "Machines", group: "Network", tile: "coarse:bg-(--avatar-green)", icon: <Network /> },
  { id: "mcp", label: "MCP", group: "Network", tile: "coarse:bg-(--avatar-teal)", icon: <Plug /> },
  { id: "keybindings", label: "Keybindings", group: "Input", tile: "coarse:bg-dim", icon: <Keyboard /> },
  { id: "keyboard", label: "Key bar", group: "Input", tile: "coarse:bg-(--avatar-orange)", icon: <PanelBottom /> },
  { id: "voice", label: "Voice input", group: "Input", tile: "coarse:bg-(--avatar-pink)", icon: <Mic /> },
  { id: "links", label: "Links", group: "System", tile: "coarse:bg-(--avatar-blue)", icon: <Link /> },
  { id: "notifications", label: "Notifications", group: "System", tile: "coarse:bg-(--avatar-teal)", icon: <Bell /> },
  { id: "privacy", label: "Privacy", group: "System", tile: "coarse:bg-(--avatar-violet)", icon: <Shield /> },
] as const;

/** The sections as the navigation groups them, groups in order, each with its sections in order. */
export function groupSections<Entry extends { readonly group: string }>(
  entries: readonly Entry[],
): readonly { readonly group: string; readonly entries: readonly Entry[] }[] {
  const groups: { group: string; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last?.group === entry.group) last.entries.push(entry);
    else groups.push({ group: entry.group, entries: [entry] });
  }
  return groups;
}

export type SettingsSection = (typeof SECTIONS)[number];
export type SectionId = SettingsSection["id"];

/** The section Settings opens on when no hash names another. */
export const DEFAULT_SECTION: SectionId = "general";

/** The id of the collapsible From a terminal details block on Machines. */
export const CONNECT_GROUP = "connect-a-machine";

/**
 * Legacy hash aliases and deep-link group anchors:
 * - `#about` -> General
 * - `#keep-awake` -> General (Keep the screen awake row)
 * - `#pair`, `#connect`, `#connect-a-machine` -> Machines (expands and lands on From a terminal)
 */
const ALIASES: Readonly<Record<string, { readonly section: SectionId; readonly group?: string }>> = {
  about: { section: "general" },
  "keep-awake": { section: "general", group: "keep-awake" },
  pair: { section: "machines", group: CONNECT_GROUP },
  connect: { section: "machines", group: CONNECT_GROUP },
  [CONNECT_GROUP]: { section: "machines", group: CONNECT_GROUP },
};

/**
 * The section a link's hash asks for, and the group in it to show, else the default section. `named` says
 * the link named one: a phone opens that section's page, and otherwise its list of sections.
 */
export function sectionFromLink(hash: string): {
  readonly section: SectionId;
  readonly group?: string;
  readonly named: boolean;
} {
  const asked = hash.replace(/^#/, "");
  const alias = Object.hasOwn(ALIASES, asked) ? ALIASES[asked] : undefined;
  if (alias !== undefined) return { ...alias, named: true };
  const section = SECTIONS.find((entry) => entry.id === asked);
  return section === undefined ? { section: DEFAULT_SECTION, named: false } : { section: section.id, named: true };
}
