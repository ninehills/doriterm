import { isJsonObject } from "@doriface/protocol";
import { useCallback, useEffect, useState } from "react";

export interface OAuthMcpDevice {
  readonly deviceId: string;
  readonly displayName: string;
  readonly clientName: string;
  readonly meshId: string;
  readonly hostId: string;
  readonly signPub: string;
  readonly createdAt: number;
  readonly lastCallAt: number | null;
  readonly revokedAt: number | null;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function toEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value !== "") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function parseDevice(value: unknown): OAuthMcpDevice | undefined {
  if (!isJsonObject(value)) return undefined;
  const { deviceId, displayName, clientName, meshId, hostId, signPub } = value;
  if (
    typeof deviceId !== "string" ||
    typeof displayName !== "string" ||
    typeof clientName !== "string" ||
    typeof meshId !== "string" ||
    typeof hostId !== "string" ||
    typeof signPub !== "string"
  ) {
    return undefined;
  }
  const createdAt = toEpochMs(value["createdAt"]) ?? 0;
  return {
    deviceId,
    displayName,
    clientName,
    meshId,
    hostId,
    signPub,
    createdAt,
    lastCallAt: toEpochMs(value["lastCallAt"]),
    revokedAt: toEpochMs(value["revokedAt"]),
  };
}

/** Fetches MCP OAuth devices from the same-origin gateway; degrades silently to [] when disabled or unreachable. */
export async function fetchOAuthDevices(
  baseUrl = "",
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<readonly OAuthMcpDevice[]> {
  try {
    const response = await fetcher(`${baseUrl}/oauth/devices`, {
      headers: { accept: "application/json" },
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) return [];
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("json")) return [];
    const body: unknown = await response.json();
    if (!isJsonObject(body) || !Array.isArray(body["devices"])) return [];
    const devices: OAuthMcpDevice[] = [];
    for (const entry of body["devices"]) {
      const parsed = parseDevice(entry);
      if (parsed !== undefined) devices.push(parsed);
    }
    return devices;
  } catch {
    return [];
  }
}

/** Revokes an MCP OAuth device's tokens and encrypted key envelope on the same-origin gateway. */
export async function revokeOAuthDevice(
  deviceId: string,
  baseUrl = "",
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  const response = await fetcher(`${baseUrl}/oauth/devices/${encodeURIComponent(deviceId)}/revoke`, {
    method: "POST",
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  return response.ok;
}

/** Finds the active MCP OAuth device corresponding to a mesh browser/client member. */
export function matchMcpDevice(
  client: { readonly hostId: string; readonly signPub?: string },
  devices: readonly OAuthMcpDevice[],
): OAuthMcpDevice | undefined {
  return devices.find(
    (device) =>
      device.revokedAt === null &&
      ((client.signPub !== undefined && client.signPub !== "" && device.signPub === client.signPub) ||
        device.hostId === client.hostId),
  );
}

/** Loads MCP devices for Settings rows, degrading silently when the gateway is not enabled. */
export function useOAuthDevices(enabled = true): {
  readonly devices: readonly OAuthMcpDevice[];
  readonly markRevoked: (deviceId: string) => void;
} {
  const [devices, setDevices] = useState<readonly OAuthMcpDevice[]>([]);
  useEffect(() => {
    if (!enabled) return undefined;
    const abort = new AbortController();
    void (async () => {
      const loaded = await fetchOAuthDevices("", fetch, abort.signal);
      if (!abort.signal.aborted) setDevices(loaded);
    })();
    return () => abort.abort();
  }, [enabled]);
  const markRevoked = useCallback((deviceId: string) => {
    const at = Date.now();
    setDevices((current) =>
      current.map((device) => (device.deviceId === deviceId ? { ...device, revokedAt: at } : device)),
    );
  }, []);
  return { devices, markRevoked };
}
