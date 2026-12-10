import { SegmentedControl, SettingRow, useT } from "@doriface/ui";
import { desktopBrowser } from "../browser/browser-bridge.ts";
import { desktopBridge } from "../desktop/bridge.ts";
import {
  LINK_KINDS,
  linkTargetStore,
  targetLabel,
  targetsFor,
  usableTarget,
  useLinkTargets,
  type LinkKind,
  type LinkTarget,
} from "../links/link-targets.ts";

const KIND_TEXT: Readonly<
  Record<LinkKind, { readonly anchor: string; readonly title: string; readonly description: string }>
> = {
  web: {
    anchor: "setting-link-web",
    title: "Web links",
    description: "http and https links a terminal prints, opened with Cmd or Ctrl and a click.",
  },
  email: {
    anchor: "setting-link-email",
    title: "Email addresses",
    description: "mailto links a terminal prints.",
  },
  file: {
    anchor: "setting-link-file",
    title: "File paths",
    description: "Paths like /home/me/report.pdf or ~/notes.md, opened on the terminal's machine.",
  },
};

/**
 * Where each kind of link opens on this device (#3091). A tap on a touch screen always asks, since a finger has no
 * modifier to tell opening a link from placing the cursor.
 */
export function LinksSection() {
  const tr = useT();
  const targets = useLinkTargets();
  const desktop = desktopBridge() !== null;
  const panes = desktopBrowser() !== null;
  return (
    <>
      {LINK_KINDS.map((kind) => {
        const entry = KIND_TEXT[kind];
        const title = tr(entry.title);
        return (
          <SettingRow
            key={kind}
            id={entry.anchor}
            title={title}
            description={
              kind === "web" && panes
                ? `${tr(entry.description)} ${tr("Add Shift to open one in the system browser.")}`
                : tr(entry.description)
            }
            control={
              <SegmentedControl<LinkTarget>
                label={tr("{title} open in", { title })}
                options={targetsFor(kind, panes).map((value) => ({ value, label: targetLabel(kind, value, desktop) }))}
                value={usableTarget(kind, targets[kind], panes)}
                onValueChange={(target) => linkTargetStore.set(kind, target)}
              />
            }
          />
        );
      })}
    </>
  );
}
