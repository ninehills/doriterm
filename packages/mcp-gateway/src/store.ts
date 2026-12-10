import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type TokenAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClientRow {
  readonly client_id: string;
  readonly client_secret_hash: string | null;
  readonly client_name: string;
  readonly redirect_uris_json: string;
  readonly token_endpoint_auth_method: TokenAuthMethod;
  readonly scope: string;
  readonly created_at: string;
}

export interface McpDeviceRow {
  readonly device_id: string;
  readonly display_name: string;
  readonly client_id: string;
  readonly client_name: string;
  readonly mesh_id: string;
  readonly host_id: string;
  readonly sign_pub: string;
  readonly noise_pub: string;
  readonly relay_url: string;
  readonly records_json: string;
  readonly created_at: string;
  readonly last_call_at: string | null;
  readonly revoked_at: string | null;
}

export interface OAuthGrantRow {
  readonly grant_id: string;
  readonly device_id: string;
  readonly client_id: string;
  readonly token_hash: string;
  readonly key_envelope: string;
  readonly scope: string;
  readonly resource: string;
  readonly created_at: string;
  readonly expires_at: number;
  readonly revoked_at: string | null;
}

export interface OAuthRefreshRow {
  readonly refresh_id: string;
  readonly family_id: string;
  readonly device_id: string;
  readonly client_id: string;
  readonly token_hash: string;
  readonly key_envelope: string;
  readonly scope: string;
  readonly resource: string;
  readonly created_at: string;
  readonly expires_at: number;
  readonly used_at: string | null;
  readonly revoked_at: string | null;
}

export interface AuditLogInput {
  readonly ts: string;
  readonly deviceId: string;
  readonly clientName: string;
  readonly targetHostId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly decision: "allow" | "deny" | "error";
  readonly durationMs: number;
}

export interface McpStore {
  getPinnedMeshId(): string | null;
  setPinnedMeshId(meshId: string): void;
  insertClient(row: OAuthClientRow): void;
  getClient(clientId: string): OAuthClientRow | null;
  issueGrantTransaction(params: {
    readonly device: McpDeviceRow;
    readonly grant: OAuthGrantRow;
    readonly refresh: OAuthRefreshRow;
  }): void;
  rotateRefreshTransaction(params: {
    readonly oldRefreshId: string;
    readonly usedAt: string;
    readonly newGrant: OAuthGrantRow;
    readonly newRefresh: OAuthRefreshRow;
  }): void;
  getGrantById(grantId: string): OAuthGrantRow | null;
  getRefreshById(refreshId: string): OAuthRefreshRow | null;
  getDevice(deviceId: string): McpDeviceRow | null;
  listDevices(): readonly McpDeviceRow[];
  touchDeviceLastCall(deviceId: string, iso: string): void;
  updateDeviceRecords(deviceId: string, recordsJson: string): void;
  revokeGrant(grantId: string, iso: string): void;
  revokeFamily(familyId: string, deviceId: string, iso: string): void;
  revokeDevice(deviceId: string, iso: string): boolean;
  insertAuditLog(entry: AuditLogInput): void;
  close(): void;
}

function openDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS gateway_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_secret_hash TEXT,
      client_name TEXT NOT NULL,
      redirect_uris_json TEXT NOT NULL,
      token_endpoint_auth_method TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_devices (
      device_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      mesh_id TEXT NOT NULL,
      host_id TEXT NOT NULL,
      sign_pub TEXT NOT NULL,
      noise_pub TEXT NOT NULL,
      relay_url TEXT NOT NULL,
      records_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_call_at TEXT,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS oauth_grants (
      grant_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      key_envelope TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at TEXT,
      FOREIGN KEY (device_id) REFERENCES mcp_devices(device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_grants_device ON oauth_grants(device_id);

    CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
      refresh_id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      key_envelope TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (device_id) REFERENCES mcp_devices(device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_refresh_family ON oauth_refresh_tokens(family_id);
    CREATE INDEX IF NOT EXISTS idx_oauth_refresh_device ON oauth_refresh_tokens(device_id);

    CREATE TABLE IF NOT EXISTS mcp_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      device_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      target_host_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      decision TEXT NOT NULL,
      duration_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_ts ON mcp_audit_logs(ts);
  `);
  return db;
}

export function createMcpStore(dbPath: string): McpStore {
  const db = openDatabase(dbPath);

  const selectMeta = db.query<{ value: string }, [string]>("SELECT value FROM gateway_meta WHERE key = ?");
  const upsertMeta = db.query<void, [string, string]>(
    "INSERT INTO gateway_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
  );
  const insertClientQ = db.query<void, [string, string | null, string, string, string, string, string]>(
    `INSERT INTO oauth_clients (
      client_id, client_secret_hash, client_name, redirect_uris_json,
      token_endpoint_auth_method, scope, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectClientQ = db.query<OAuthClientRow, [string]>("SELECT * FROM oauth_clients WHERE client_id = ?");
  const insertDeviceQ = db.query<
    void,
    [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string | null,
      string | null,
    ]
  >(
    `INSERT INTO mcp_devices (
      device_id, display_name, client_id, client_name, mesh_id, host_id,
      sign_pub, noise_pub, relay_url, records_json, created_at, last_call_at, revoked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertGrantQ = db.query<void, [string, string, string, string, string, string, string, string, number]>(
    `INSERT INTO oauth_grants (
      grant_id, device_id, client_id, token_hash, key_envelope, scope, resource, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertRefreshQ = db.query<
    void,
    [string, string, string, string, string, string, string, string, string, number]
  >(
    `INSERT INTO oauth_refresh_tokens (
      refresh_id, family_id, device_id, client_id, token_hash, key_envelope, scope, resource, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectGrantQ = db.query<OAuthGrantRow, [string]>("SELECT * FROM oauth_grants WHERE grant_id = ?");
  const selectRefreshQ = db.query<OAuthRefreshRow, [string]>("SELECT * FROM oauth_refresh_tokens WHERE refresh_id = ?");
  const selectDeviceQ = db.query<McpDeviceRow, [string]>("SELECT * FROM mcp_devices WHERE device_id = ?");
  const listDevicesQ = db.query<McpDeviceRow, []>("SELECT * FROM mcp_devices ORDER BY created_at DESC");
  const touchDeviceQ = db.query<void, [string, string]>("UPDATE mcp_devices SET last_call_at = ? WHERE device_id = ?");
  const updateRecordsQ = db.query<void, [string, string]>(
    "UPDATE mcp_devices SET records_json = ? WHERE device_id = ?",
  );
  const markRefreshUsedQ = db.query<void, [string, string]>(
    "UPDATE oauth_refresh_tokens SET used_at = ?, key_envelope = '' WHERE refresh_id = ?",
  );
  const revokeGrantQ = db.query<void, [string, string]>(
    "UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), key_envelope = '' WHERE grant_id = ?",
  );
  const revokeFamilyRefreshQ = db.query<void, [string, string]>(
    "UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?), key_envelope = '' WHERE family_id = ?",
  );
  const revokeDeviceGrantsQ = db.query<void, [string, string]>(
    "UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), key_envelope = '' WHERE device_id = ?",
  );
  const revokeDeviceRefreshQ = db.query<void, [string, string]>(
    "UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?), key_envelope = '' WHERE device_id = ?",
  );
  const revokeDeviceQ = db.query<void, [string, string]>(
    "UPDATE mcp_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE device_id = ?",
  );
  const insertAuditQ = db.query<void, [string, string, string, string, string, string, string, number]>(
    `INSERT INTO mcp_audit_logs (
      ts, device_id, client_name, target_host_id, tool_name, summary, decision, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const issueTx = db.transaction(
    (params: { readonly device: McpDeviceRow; readonly grant: OAuthGrantRow; readonly refresh: OAuthRefreshRow }) => {
      const { device, grant, refresh } = params;
      upsertMeta.run("pinned_mesh_id", device.mesh_id);
      insertDeviceQ.run(
        device.device_id,
        device.display_name,
        device.client_id,
        device.client_name,
        device.mesh_id,
        device.host_id,
        device.sign_pub,
        device.noise_pub,
        device.relay_url,
        device.records_json,
        device.created_at,
        device.last_call_at,
        device.revoked_at,
      );
      insertGrantQ.run(
        grant.grant_id,
        grant.device_id,
        grant.client_id,
        grant.token_hash,
        grant.key_envelope,
        grant.scope,
        grant.resource,
        grant.created_at,
        grant.expires_at,
      );
      insertRefreshQ.run(
        refresh.refresh_id,
        refresh.family_id,
        refresh.device_id,
        refresh.client_id,
        refresh.token_hash,
        refresh.key_envelope,
        refresh.scope,
        refresh.resource,
        refresh.created_at,
        refresh.expires_at,
      );
    },
  );

  const rotateTx = db.transaction(
    (params: {
      readonly oldRefreshId: string;
      readonly usedAt: string;
      readonly newGrant: OAuthGrantRow;
      readonly newRefresh: OAuthRefreshRow;
    }) => {
      const { oldRefreshId, usedAt, newGrant, newRefresh } = params;
      markRefreshUsedQ.run(usedAt, oldRefreshId);
      insertGrantQ.run(
        newGrant.grant_id,
        newGrant.device_id,
        newGrant.client_id,
        newGrant.token_hash,
        newGrant.key_envelope,
        newGrant.scope,
        newGrant.resource,
        newGrant.created_at,
        newGrant.expires_at,
      );
      insertRefreshQ.run(
        newRefresh.refresh_id,
        newRefresh.family_id,
        newRefresh.device_id,
        newRefresh.client_id,
        newRefresh.token_hash,
        newRefresh.key_envelope,
        newRefresh.scope,
        newRefresh.resource,
        newRefresh.created_at,
        newRefresh.expires_at,
      );
    },
  );

  const revokeFamilyTx = db.transaction((familyId: string, deviceId: string, iso: string) => {
    revokeFamilyRefreshQ.run(iso, familyId);
    revokeDeviceGrantsQ.run(iso, deviceId);
  });

  const revokeDeviceTx = db.transaction((deviceId: string, iso: string): boolean => {
    if (selectDeviceQ.get(deviceId) === null) return false;
    revokeDeviceQ.run(iso, deviceId);
    revokeDeviceGrantsQ.run(iso, deviceId);
    revokeDeviceRefreshQ.run(iso, deviceId);
    return true;
  });

  return {
    getPinnedMeshId: () => selectMeta.get("pinned_mesh_id")?.value ?? null,
    setPinnedMeshId: (meshId) => upsertMeta.run("pinned_mesh_id", meshId),
    insertClient: (row) =>
      insertClientQ.run(
        row.client_id,
        row.client_secret_hash,
        row.client_name,
        row.redirect_uris_json,
        row.token_endpoint_auth_method,
        row.scope,
        row.created_at,
      ),
    getClient: (clientId) => selectClientQ.get(clientId),
    issueGrantTransaction: issueTx,
    rotateRefreshTransaction: rotateTx,
    getGrantById: (grantId) => selectGrantQ.get(grantId),
    getRefreshById: (refreshId) => selectRefreshQ.get(refreshId),
    getDevice: (deviceId) => selectDeviceQ.get(deviceId),
    listDevices: () => listDevicesQ.all(),
    touchDeviceLastCall: (deviceId, iso) => touchDeviceQ.run(iso, deviceId),
    updateDeviceRecords: (deviceId, recordsJson) => updateRecordsQ.run(recordsJson, deviceId),
    revokeGrant: (grantId, iso) => revokeGrantQ.run(iso, grantId),
    revokeFamily: revokeFamilyTx,
    revokeDevice: revokeDeviceTx,
    insertAuditLog: (entry) =>
      insertAuditQ.run(
        entry.ts,
        entry.deviceId,
        entry.clientName,
        entry.targetHostId,
        entry.toolName,
        entry.summary,
        entry.decision,
        entry.durationMs,
      ),
    close: () => db.close(),
  };
}
