import type { HcConnection } from "@doriface/client";
import { Button, useT } from "@doriface/ui";
import { useEffect, useRef, useState } from "react";
import type { LoomrThemeBridge, MountedLoomr } from "../../../../vendor/loomr/web/dist/embed.js";
import { darkAppearance, subscribeAppearance, toggleAppearance } from "../appearance/appearance.ts";
import { useConnectionSettings } from "../connection/store.ts";
import { useMachinesContext } from "../workspace/use-machines.ts";
import { ModeControls } from "./loomr-mode-switch.tsx";
import { createLoomrTransport } from "./loomr-transport.ts";

const theme: LoomrThemeBridge = { dark: darkAppearance, toggle: toggleAppearance, subscribe: subscribeAppearance };
let sheet: CSSStyleSheet | undefined;

async function loadEmbed() {
  const [{ mountLoomr }, { default: css }] = await Promise.all([
    import("../../../../vendor/loomr/web/dist/embed.js"),
    import("../../../../vendor/loomr/web/dist/embed.css?raw"),
  ]);
  if (!sheet) {
    const styles = new CSSStyleSheet();
    styles.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, styles];
    sheet = styles;
  }
  return mountLoomr;
}

interface LoomrShellProps {
  readonly connection: HcConnection;
  readonly compact: boolean;
  readonly visible: boolean;
  readonly onOpenTerminal: (address: string) => void;
}

export function LoomrShell({ connection, compact, visible, onOpenTerminal }: LoomrShellProps) {
  const t = useT();
  const { entries } = useMachinesContext();
  const [remote, setRemote] = useState<string | null>(null);
  const connected = entries.filter((entry) => entry.state === "connected");
  const selected = connected.find((entry) => !entry.local && entry.core === remote);
  const machine = selected?.name ?? null;
  const settings = useConnectionSettings();
  const local = !compact && settings.mode === "loopback" && machine === null;
  const url = local ? settings.loopbackUrl : null;
  const token = local ? settings.token : "";
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<MountedLoomr | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (remote !== null && machine === null) setRemote(null);
  }, [machine, remote]);

  useEffect(() => {
    const root = container.current;
    if (root === null) return;
    let disposed = false;
    setFailed(false);
    const start = async () => {
      const mount = await loadEmbed();
      if (disposed) return;
      handle.current = mount(root, {
        transport: createLoomrTransport(connection, machine, url, token),
        theme,
        onOpenTerminal: (id) => onOpenTerminal(machine === null || id.includes("/") ? id : `${machine}/${id}`),
      });
    };
    void start().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      handle.current?.dispose();
      handle.current = null;
    };
  }, [connection, machine, url, token, onOpenTerminal, attempt]);

  useEffect(() => {
    if (visible) handle.current?.refresh();
  }, [visible]);

  return (
    <div hidden={!visible}>
      <div className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background pr-(--safe-right) pl-(--safe-left)">
        <header
          data-titlebar
          data-phone-top={compact || undefined}
          className="flex h-[calc(var(--tabbar-height)+var(--safe-top))] shrink-0 items-center gap-2 border-b border-border bg-chrome pt-(--safe-top) pr-2.5 pl-[var(--titlebar-inset-start,0.5rem)]"
        >
          <select
            aria-label={t("Loomr machine")}
            value={selected?.core ?? ""}
            onChange={(event) => setRemote(event.target.value || null)}
            className="mr-auto h-9 min-w-0 max-w-64 truncate rounded-md bg-chrome px-1 text-sm text-foreground [-webkit-app-region:no-drag]"
          >
            {connected.map((entry) => (
              <option key={entry.core} value={entry.local ? "" : entry.core}>
                {entry.local && connected.length > 1 ? t("{name} (local)", { name: entry.name }) : entry.name}
              </option>
            ))}
          </select>
          <ModeControls />
        </header>
        {failed ? (
          <div role="alert" className="m-auto flex items-center gap-2 p-4">
            {t("Could not load Loomr")}
            <Button onClick={() => setAttempt(attempt + 1)}>{t("Retry")}</Button>
          </div>
        ) : null}
        <div
          ref={container}
          className="loomr-root h-full min-h-0 w-full flex-1 overflow-hidden [&>div:first-child]:pt-0!"
        />
      </div>
    </div>
  );
}
