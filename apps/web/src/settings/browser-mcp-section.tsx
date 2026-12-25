import { Button, useT } from "@doriface/ui";
import { useEffect, useRef, useState } from "react";
import { listBrowserMcpTerminals, openBrowserMcp } from "../connection/browser-mcp.ts";
import { connectionStore } from "../connection/store.ts";

interface Listing {
  readonly status: string | null;
  readonly terminals: readonly string[] | null;
}

export function BrowserMcpSection() {
  const tr = useT();
  const active = useRef<AbortController | null>(null);
  const [{ status, terminals }, setListing] = useState<Listing>({
    status: null,
    terminals: [],
  });
  useEffect(() => () => active.current?.abort(), []);

  async function list() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const settings = connectionStore.settings;
    const host = settings.hostName || tr("the paired host");
    setListing({ status: tr("Connecting to {host}…", { host }), terminals: null });
    try {
      const link = await openBrowserMcp(settings, signal);
      const addresses = await listBrowserMcpTerminals(link, signal);
      if (controller.signal.aborted) return;
      setListing({
        status: tr("{count} terminals on {host}. Disconnected.", { count: addresses.length, host }),
        terminals: addresses,
      });
    } catch {
      if (!controller.signal.aborted) {
        setListing({
          status: tr(
            "Could not list terminals. Check that the host is online, MCP is on, and this browser is still paired.",
          ),
          terminals: [],
        });
      }
    } finally {
      active.current = null;
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button size="sm" disabled={terminals === null} onClick={() => void list()}>
        {tr("List terminals via MCP")}
      </Button>
      <p role="status" className="text-prose text-muted-foreground">
        {status ?? tr("Pair this browser with a host, then list its terminals.")}
      </p>
      {terminals !== null && terminals.length > 0 && (
        <ul>
          {terminals.map((address) => (
            <li key={address}>{address}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
