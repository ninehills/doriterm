import type { CardBody } from "@doriface/mesh";
import { meshRevokeCommand, type MeshMemberStatus } from "@doriface/protocol";
import { Badge, Button, SettingRow } from "@doriface/ui";
import { useState } from "react";
import type { MeshRevoke } from "../desktop/mesh-revoke.ts";
import { Command } from "../mesh/mesh-rows.tsx";
import { matchMcpDevice, type OAuthMcpDevice, revokeOAuthDevice, useOAuthDevices } from "../oauth/mcp-devices.ts";
import { formatAge } from "../workspace/model.ts";
import { Subgroup } from "./settings-layout.tsx";

export function RevokeCommand({ name }: { readonly name: string }) {
  const command = meshRevokeCommand(name);
  return command === undefined ? null : <Command command={command} label={`Copy the command that removes ${name}`} />;
}

function ageLabel(at: number | null | undefined, now: number): string {
  if (at === undefined || at === null) return "not recorded";
  const age = formatAge(at, now);
  return age === "<1m" ? "just now" : `${age} ago`;
}

/** Revokes an MCP OAuth device's tokens and, when a signed mesh revoke path is available, revokes its single mesh key. */
export async function revokeMcpMember(
  deviceId: string,
  memberRef: string,
  options: {
    readonly revokeOAuth?: ((deviceId: string) => Promise<boolean>) | undefined;
    readonly meshRevoke?: MeshRevoke | null | undefined;
  } = {},
): Promise<boolean> {
  const revokeOAuth = options.revokeOAuth ?? revokeOAuthDevice;
  const ok = await revokeOAuth(deviceId);
  if (!ok) return false;
  if (options.meshRevoke !== undefined && options.meshRevoke !== null) {
    const plan = await options.meshRevoke(memberRef).catch(() => ({ refused: "" }));
    if (!("refused" in plan)) {
      const expect = [...plan.subjects, ...plan.clients].map((entry) => entry.hostId);
      if (expect.length <= 1) await options.meshRevoke(memberRef, expect).catch(() => undefined);
    }
  }
  return true;
}

/** Session times belong to one reporting machine; signed membership supplies the names and identities. */
export function BrowserMemberList({
  clients,
  self,
  observer,
  observations,
  readmissions,
  now,
  mcpDevices,
  onRevokeMcpDevice,
  meshRevoke,
  onRevoked,
}: {
  /** `signPub` marks this browser's own entry; the owner's mesh panel lists clients from status, which has none. */
  readonly clients: readonly (Pick<CardBody, "hostId" | "name"> & { readonly signPub?: string })[];
  readonly self: string | undefined;
  readonly observer: string | undefined;
  readonly observations: readonly Pick<MeshMemberStatus, "hostId" | "lastSessionAt">[] | undefined;
  readonly now: number;
  readonly readmissions?: readonly { readonly signPub: string; readonly at: number }[] | undefined;
  readonly mcpDevices?: readonly OAuthMcpDevice[] | undefined;
  readonly onRevokeMcpDevice?: ((deviceId: string) => Promise<boolean>) | undefined;
  readonly meshRevoke?: MeshRevoke | null | undefined;
  readonly onRevoked?: (() => void) | undefined;
}) {
  const loaded = useOAuthDevices(mcpDevices === undefined);
  const devices = mcpDevices ?? loaded.devices;
  const [revokingId, setRevokingId] = useState<string | undefined>();
  const [revokedIds, setRevokedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  const revokeMcp = async (device: OAuthMcpDevice, hostId: string): Promise<void> => {
    setRevokingId(device.deviceId);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[device.deviceId];
      return next;
    });
    try {
      const ok = await revokeMcpMember(device.deviceId, hostId, {
        revokeOAuth: onRevokeMcpDevice,
        meshRevoke,
      });
      if (!ok) {
        setErrors((prev) => ({ ...prev, [device.deviceId]: "Could not revoke OAuth access." }));
        return;
      }
      loaded.markRevoked(device.deviceId);
      setRevokedIds((prev) => new Set([...prev, device.deviceId]));
      onRevoked?.();
    } catch (error) {
      setErrors((prev) => ({
        ...prev,
        [device.deviceId]: error instanceof Error ? error.message : "Could not revoke OAuth access.",
      }));
    } finally {
      setRevokingId((current) => (current === device.deviceId ? undefined : current));
    }
  };

  return (
    <Subgroup id="browser-members" title="Browsers and phones">
      {clients.map((client) => {
        const restored = readmissions?.find((entry) => entry.signPub === client.signPub)?.at;
        const at = observations?.find((member) => member.hostId === client.hostId)?.lastSessionAt;
        const time = ageLabel(at, now);
        const report =
          observer === undefined || observations === undefined
            ? "Last session: unavailable"
            : `Last session on ${observer}: ${time}`;
        const mcpDevice = matchMcpDevice(client, devices);
        const isRevoked = mcpDevice !== undefined && revokedIds.has(mcpDevice.deviceId);
        const revokeError = mcpDevice === undefined ? undefined : errors[mcpDevice.deviceId];
        const baseTitle = `${client.name}${client.signPub !== undefined && client.signPub === self ? " (this browser)" : ""}`;
        return (
          <SettingRow
            key={client.hostId}
            inline={mcpDevice !== undefined}
            title={
              mcpDevice === undefined ? (
                baseTitle
              ) : (
                <span className="inline-flex items-center gap-2">
                  <span>{baseTitle}</span>
                  <Badge tone="neutral">MCP</Badge>
                </span>
              )
            }
            description={
              <>
                <span className="block">{report}</span>
                {mcpDevice === undefined ? null : (
                  <span className="block">
                    {`OAuth client: ${mcpDevice.clientName} · Last MCP call: ${ageLabel(mcpDevice.lastCallAt, now)}`}
                  </span>
                )}
                {isRevoked ? <span className="block text-muted-foreground">OAuth access revoked.</span> : null}
                {revokeError === undefined ? null : (
                  <span className="block text-status-blocked-text">{revokeError}</span>
                )}
                {restored === undefined ? null : (
                  <span className="block">
                    Readmitted at{" "}
                    <time dateTime={new Date(restored).toISOString()}>{new Date(restored).toLocaleString()}</time>.
                  </span>
                )}
                <RevokeCommand name={client.name} />
              </>
            }
            control={
              mcpDevice !== undefined && !isRevoked ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  aria-label={`Revoke ${client.name}`}
                  loading={revokingId === mcpDevice.deviceId}
                  disabled={revokingId !== undefined}
                  onClick={() => void revokeMcp(mcpDevice, client.hostId)}
                >
                  Revoke
                </Button>
              ) : null
            }
          />
        );
      })}
    </Subgroup>
  );
}
