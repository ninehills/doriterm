import { useMachineName } from "../connection/attached-name.ts";
import type { HcConnection } from "@doriface/client";
import { formatBytes, type MeshRelayUsage, relayUsageKindWord } from "@doriface/protocol";
import { Notice, SettingRow, useT } from "@doriface/ui";
import { useConnection } from "../connection/store.ts";
import { type RelayUsageState as UsageState, useRelayUsage } from "../mesh/use-relay-usage.ts";

const both = (count: { readonly received: number; readonly sent: number }, tr: ReturnType<typeof useT>): string =>
  tr("{received} received · {sent} sent", {
    received: formatBytes(count.received),
    sent: formatBytes(count.sent),
  });

const sumOf = (counts: readonly { readonly received: number; readonly sent: number }[]) => ({
  received: counts.reduce((total, count) => total + count.received, 0),
  sent: counts.reduce((total, count) => total + count.sent, 0),
});

const relayHost = (origin: string): string => (URL.canParse(origin) ? new URL(origin).host : origin);

const Detail = ({ children }: { readonly children: string }) => (
  <p className="py-3 text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">{children}</p>
);

export function RelayUsageRows({ usage }: { readonly usage: MeshRelayUsage }) {
  const tr = useT();
  if (usage.days.length === 0) return <Detail>{tr("Nothing has passed through the relay yet.")}</Detail>;
  const days = sumOf(usage.days);
  return (
    <ul aria-label={tr("Relay usage")} className="flex flex-col divide-y divide-border">
      <li>
        <SettingRow
          className="border-b-0"
          control={null}
          title={tr("Last 24 hours")}
          description={both(sumOf(usage.quarters), tr)}
        />
      </li>
      {usage.recent.map((row) => (
        <li key={`${row.peer} ${row.kind} ${row.relay}`}>
          <SettingRow
            className="border-b-0"
            control={null}
            title={`${row.name ?? tr("Unknown device")} · ${tr(relayUsageKindWord(row.kind))}`}
            description={`${both(row, tr)} · ${relayHost(row.relay)}`}
          />
        </li>
      ))}
      <li>
        <SettingRow
          className="border-b-0"
          control={null}
          title={usage.days.length === 1 ? tr("Last 1 day") : tr("Last {count} days", { count: usage.days.length })}
          description={both(days, tr)}
        />
      </li>
    </ul>
  );
}

/** One of the host's count states: the numbers, or a line saying why there are none. */
export function RelayUsageState({ state }: { readonly state: UsageState }) {
  const tr = useT();
  switch (state.kind) {
    case "counted":
      return <RelayUsageRows usage={state.usage} />;
    case "loading":
      return <Detail>{tr("Reading this host's count…")}</Detail>;
    case "no-uplink":
      return <Detail>{tr("This host keeps no relay uplink, so nothing passes through a relay.")}</Detail>;
    case "older-host":
      return (
        <Detail>{tr("This host does not count its relay traffic yet. Update it to see the numbers here.")}</Detail>
      );
  }
}

function HostRelayUsage({ connection }: { readonly connection: HcConnection }) {
  return <RelayUsageState state={useRelayUsage(connection)} />;
}

/**
 * What the connected host passed through the relay, as that host counts it: encrypted bytes only, kept on the host,
 * sent nowhere else.
 */
export function RelayUsageSection() {
  const tr = useT();
  const state = useConnection();
  const attachedName = useMachineName(state.phase === "open" ? state.connection : null);
  if (state.phase !== "open")
    return (
      <Notice tone="info" title={tr("Not connected")}>
        {tr("Connect to your host to see what it passed through the relay.")}
      </Notice>
    );
  return (
    <>
      <p className="py-3 text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
        {tr(
          "The encrypted bytes {host} passed through the relay, counted on that computer. It adds up lengths only, never reads what they carry, and sends the numbers nowhere.",
          { host: attachedName },
        )}
      </p>
      <HostRelayUsage connection={state.connection} />
    </>
  );
}
