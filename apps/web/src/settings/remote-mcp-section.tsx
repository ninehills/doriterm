import { Badge, Button, CopyBlock, SettingRow, useT } from "@doriface/ui";
import { useState } from "react";
import { useConnectionSettings } from "../connection/store.ts";
import { desktopMcp } from "../desktop/mcp-bridge.ts";
import type { MeshRevoke } from "../desktop/mesh-revoke.ts";
import { useMeshRevoke } from "../mesh/use-mesh-revoke.ts";
import { type OAuthMcpDevice, useOAuthDevices } from "../oauth/mcp-devices.ts";
import { formatAge } from "../workspace/model.ts";
import { useNow } from "../workspace/use-now.ts";
import { AGENTS, agentSnippet } from "./agent-snippets.ts";
import { BrowserMcpSection } from "./browser-mcp-section.tsx";
import { revokeMcpMember } from "./browser-members.tsx";
import { McpSection } from "./mcp-section.tsx";
import { mcpSurface } from "./mcp-view.ts";
import { listRowClass } from "./row-classes.ts";
import { SectionHeader, SettingsCard } from "./settings-layout.tsx";

/** The self-hosted Remote Cluster MCP endpoint URL (OAuth 2.1) for the current origin. */
export function remoteMcpUrl(origin?: string): string {
  const base = origin ?? (typeof window === "undefined" ? "" : window.location.origin);
  return `${base.replace(/\/+$/, "")}/mcp`;
}

function lastCallLabel(at: number | null, now: number, tr: ReturnType<typeof useT>): string {
  if (at === null) return tr("not recorded");
  const age = formatAge(at, now);
  return age === "<1m" ? tr("just now") : tr("{age} ago", { age });
}

export interface RemoteMcpProps {
  readonly joinedBrowser: boolean;
  readonly origin?: string;
  readonly devices?: readonly OAuthMcpDevice[];
  readonly onRevokeDevice?: (deviceId: string) => Promise<boolean>;
  readonly meshRevoke?: MeshRevoke | null;
}

function RemoteMcpView({
  joinedBrowser,
  origin,
  devices: givenDevices,
  onRevokeDevice,
  meshRevoke,
}: RemoteMcpProps & { readonly meshRevoke: MeshRevoke | null }) {
  const tr = useT();
  const endpoint = remoteMcpUrl(origin);
  const loaded = useOAuthDevices(givenDevices === undefined);
  const devices = givenDevices ?? loaded.devices;
  const now = useNow();
  const [copied, setCopied] = useState(false);
  const [revokingId, setRevokingId] = useState<string | undefined>();
  const [revokedIds, setRevokedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const desktop = desktopMcp() !== null;

  const activeDevices = devices.filter((device) => device.revokedAt === null && !revokedIds.has(device.deviceId));

  const copyEndpoint = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(endpoint);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const revoke = async (device: OAuthMcpDevice): Promise<void> => {
    setRevokingId(device.deviceId);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[device.deviceId];
      return next;
    });
    try {
      const ok = await revokeMcpMember(device.deviceId, device.hostId, {
        revokeOAuth: onRevokeDevice,
        meshRevoke,
      });
      if (!ok) {
        setErrors((prev) => ({ ...prev, [device.deviceId]: tr("Could not revoke OAuth access.") }));
        return;
      }
      loaded.markRevoked(device.deviceId);
      setRevokedIds((prev) => new Set([...prev, device.deviceId]));
    } catch (error) {
      setErrors((prev) => ({
        ...prev,
        [device.deviceId]: error instanceof Error ? error.message : tr("Could not revoke OAuth access."),
      }));
    } finally {
      setRevokingId((current) => (current === device.deviceId ? undefined : current));
    }
  };

  return (
    <section className="flex flex-col">
      <SectionHeader title={tr("Remote Cluster MCP (OAuth 2.1)")} />
      <SettingsCard>
        <SettingRow
          id="setting-remote-mcp-url"
          title={tr("Remote Cluster MCP")}
          description={
            <div className="flex flex-col gap-2">
              <p>
                {tr(
                  "Use this endpoint to connect ChatGPT, Gemini, Claude, Cursor, or Antigravity with automatic OAuth 2.1 login.",
                )}
              </p>
              <CopyBlock
                label={tr("Remote MCP endpoint")}
                copyLabel={tr("Copy")}
                text={endpoint}
                copied={copied}
                onCopy={() => void copyEndpoint()}
              />
            </div>
          }
          control={null}
        />
        <div data-list-row className={listRowClass}>
          <h3 className="text-base text-foreground">{tr("Authorized remote MCP clients")}</h3>
        </div>
        {activeDevices.length === 0 ? (
          <p className="py-3 text-(length:--settings-row-detail) leading-5 text-muted-foreground">
            {tr("No remote MCP clients authorized yet.")}
          </p>
        ) : (
          activeDevices.map((device) => {
            const error = errors[device.deviceId];
            return (
              <SettingRow
                key={device.deviceId}
                inline
                title={
                  <span className="inline-flex items-center gap-2">
                    <span>{device.displayName}</span>
                    <Badge tone="neutral">OAuth 2.1</Badge>
                  </span>
                }
                description={
                  <>
                    <span className="block">
                      {tr("OAuth client: {client} · Last MCP call: {when}", {
                        client: device.clientName,
                        when: lastCallLabel(device.lastCallAt, now, tr),
                      })}
                    </span>
                    {error === undefined ? null : <span className="block text-status-blocked-text">{error}</span>}
                  </>
                }
                control={
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    aria-label={tr("Revoke {name}", { name: device.displayName })}
                    loading={revokingId === device.deviceId}
                    disabled={revokingId !== undefined}
                    onClick={() => void revoke(device)}
                  >
                    {tr("Revoke")}
                  </Button>
                }
              />
            );
          })
        )}
        {mcpSurface({ joinedBrowser, desktop }) === "browser" ? (
          <div className="border-t border-border py-3">
            <BrowserMcpSection />
          </div>
        ) : null}
      </SettingsCard>
    </section>
  );
}

function LiveRemoteMcpSection(props: Omit<RemoteMcpProps, "meshRevoke">) {
  const meshRevoke = useMeshRevoke();
  return <RemoteMcpView {...props} meshRevoke={meshRevoke} />;
}

/**
 * Remote Cluster MCP (OAuth 2.1) card: shows the self-hosted `/mcp` endpoint with one-click copy, manages authorized
 * remote OAuth MCP clients with revoke, and preserves browser MCP diagnostics when applicable.
 */
export function RemoteMcpSection(props: RemoteMcpProps) {
  return props.meshRevoke !== undefined ? (
    <RemoteMcpView {...props} meshRevoke={props.meshRevoke} />
  ) : (
    <LiveRemoteMcpSection {...props} />
  );
}

/** Local Host MCP (stdio) snippets for browsers or standalone preview without a desktop bridge. */
export function LocalMcpSnippets({ hostId }: { readonly hostId: string }) {
  const tr = useT();
  const [copied, setCopied] = useState<{ readonly key: string; readonly text: string } | null>(null);

  const copy = async (key: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied({ key, text });
    } catch {
      setCopied(null);
    }
  };

  return (
    <>
      <SettingRow
        id="setting-local-mcp"
        title={tr("Local Host MCP")}
        description={tr(
          "Run doriface-host in stdio MCP mode on a machine paired with your host. Use the desktop app on that machine to toggle MCP and generate one-time pairing invites.",
        )}
        control={null}
      />
      {AGENTS.map((agent) => {
        const snippet = agentSnippet(agent, hostId || "<host-id>");
        const title = agent === "other" ? tr(snippet.title) : snippet.title;
        return (
          <div key={agent} data-list-row className={`${listRowClass} flex-col items-stretch gap-2`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <p className="text-base text-foreground">{title}</p>
              {snippet.where === null ? null : (
                <p className="font-mono text-xs text-muted-foreground">
                  {agent === "other" ? tr(snippet.where) : snippet.where}
                </p>
              )}
            </div>
            <CopyBlock
              label={tr("{title} config", { title })}
              copyLabel={tr("Copy")}
              text={snippet.text}
              copied={copied?.key === agent && copied.text === snippet.text}
              onCopy={() => void copy(agent, snippet.text)}
            />
          </div>
        );
      })}
    </>
  );
}

function BrowserLocalMcpSnippets() {
  const { hostId } = useConnectionSettings();
  return <LocalMcpSnippets hostId={hostId} />;
}

/** Local Host MCP (stdio) card: full desktop switch/clients on desktop, or stdio config snippets in a browser. */
export function LocalMcpCard({ joinedBrowser, hostId }: { readonly joinedBrowser: boolean; readonly hostId?: string }) {
  const tr = useT();
  const desktop = desktopMcp() !== null;

  return (
    <section className="flex flex-col">
      <SectionHeader title={tr("Local Host MCP (stdio)")} />
      <SettingsCard>
        {!joinedBrowser && desktop ? (
          <McpSection />
        ) : hostId !== undefined ? (
          <LocalMcpSnippets hostId={hostId} />
        ) : (
          <BrowserLocalMcpSnippets />
        )}
      </SettingsCard>
    </section>
  );
}

/** Standalone Settings > MCP screen: Remote Cluster MCP (OAuth 2.1) + Local Host MCP (stdio). */
export function McpPage({ joinedBrowser }: { readonly joinedBrowser: boolean }) {
  const tr = useT();
  return (
    <>
      <p className="max-w-measure px-(--settings-caption-inset) text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
        {tr(
          "Connect AI assistants to your terminals through the self-hosted Remote Cluster MCP (OAuth 2.1) endpoint or a local doriface-host stdio bridge.",
        )}
      </p>
      <RemoteMcpSection joinedBrowser={joinedBrowser} />
      <LocalMcpCard joinedBrowser={joinedBrowser} />
    </>
  );
}
