import { HcConnection } from "../../../packages/client/src/index.ts";
import { base64urlEncode } from "../../../packages/crypto/src/index.ts";
import {
  isJsonObject,
  MESH_APPROVAL_DOC,
  MESH_OFFER_DOC,
  MESH_STATUS_DOC,
  parseMeshOfferDoc,
  parseMeshStatus,
  type JsonValue,
} from "../../../packages/protocol/src/index.ts";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateToken, SUBPROTOCOL } from "../../host/src/auth.ts";
import { startHost, type Host } from "../../host/src/host.ts";
import { spawnHcLink } from "../../host/src/mesh/hc-machines.ts";
import { McpSwitch } from "../../host/src/state/mcp-switch.ts";
import { createHcSession, type HcSession } from "../../host/src/testing/hc-session.ts";
import { ownMeshSession } from "../../host/src/testing/mesh-session.ts";
import { parseSelfhostConfig } from "./config.ts";
import { createStandaloneRelay, parseRelayConfig } from "./relay-contract.ts";
import { createSelfhostServer, type RunningSelfhostServer } from "./server.ts";

setDefaultTimeout(30_000);

const ORIGIN = "https://dori.ninehills.tech";
const REDIRECT_URI = "https://chatgpt.com/connector_platform_oauth_redirect";

function pkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64urlEncode(new Uint8Array(createHash("sha256").update(verifier).digest()));
  return { verifier, challenge };
}

async function waitForDoc(
  core: HcConnection,
  docName: string,
  predicate: (value: JsonValue) => boolean,
): Promise<JsonValue> {
  const feed = await core.subscribe();
  let changed = Promise.withResolvers<void>();
  feed.onEvent((event) => {
    if (event.type === "doc" && event.data.name === docName) changed.resolve();
  });
  try {
    const check = async (): Promise<JsonValue> => {
      const current = (await core.call("doc.get", { name: docName })).value;
      if (predicate(current)) return current;
      await changed.promise;
      changed = Promise.withResolvers<void>();
      return check();
    };
    return await check();
  } finally {
    feed.close();
  }
}

async function waitForApprovedStatus(
  baseUrl: string,
  sessionId: string,
): Promise<{ readonly status: string; readonly redirectUrl?: string; readonly deviceId?: string }> {
  const deadline = performance.now() + 15_000;
  const poll = async (): Promise<{
    readonly status: string;
    readonly redirectUrl?: string;
    readonly deviceId?: string;
  }> => {
    const res = await fetch(`${baseUrl}/oauth/authorize/status?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { Origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      readonly status: string;
      readonly redirectUrl?: string;
      readonly deviceId?: string;
    };
    if (body.status !== "pending" || performance.now() >= deadline) return body;
    return poll();
  };
  return poll();
}

describe("selfhost single-port full-stack MCP Gateway integration (zero mock, real relay + host + hc)", () => {
  let rootDir = "";
  let hostStateDir = "";
  let running: RunningSelfhostServer;
  let hcSession: HcSession;
  let host: Host;
  let ownerWs: WebSocket;
  let coreLink: ReturnType<typeof spawnHcLink>;
  let core: HcConnection;

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "dori-selfhost-mcp-e2e-"));
    const webDir = join(rootDir, "web");
    const landingDir = join(rootDir, "landing");
    const releasesDir = join(rootDir, "releases");
    hostStateDir = join(rootDir, "host-state");
    mkdirSync(webDir, { recursive: true });
    mkdirSync(landingDir, { recursive: true });
    mkdirSync(releasesDir, { recursive: true });
    mkdirSync(hostStateDir, { recursive: true });

    writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Doriterm OAuth SPA</body></html>");

    const config = parseSelfhostConfig({
      SELFHOST_HOST: "127.0.0.1",
      SELFHOST_PORT: "0",
      SELFHOST_ORIGIN: ORIGIN,
      SELFHOST_DATA_DIR: rootDir,
      SELFHOST_RELEASES_DIR: releasesDir,
      SELFHOST_WEB_DIR: webDir,
      SELFHOST_LANDING_DIR: landingDir,
      SELFHOST_MCP_ENABLED: "1",
    });

    const relay = createStandaloneRelay({
      relayOrigin: "",
      dbPath: config.relayDbPath,
      config: parseRelayConfig({}),
    });

    running = createSelfhostServer({ config, relay });
    hcSession = await ownMeshSession(createHcSession("selfhost-mcp-e2e"));

    const hostConnected = Promise.withResolvers<void>();
    const token = generateToken();
    host = await startHost({
      listen: { hostname: "127.0.0.1", port: 0 },
      token,
      hc: hcSession.hc,
      session: hcSession.name,
      env: hcSession.env,
      stateDir: hostStateDir,
      relay: { url: running.url },
      log: (line) => {
        if (line.includes("relay: connected to")) hostConnected.resolve();
      },
    });

    // Verify local `doriface-host mcp on` is NOT enabled (remote MCP gateway is fully decoupled).
    expect(new McpSwitch(hostStateDir).enabled()).toBe(false);

    // Open one owner loopback pipe so the host starts its core-side mesh offer/approval watcher.
    ownerWs = new WebSocket(host.url, [SUBPROTOCOL, `doriface.token.${token}`]);
    await new Promise<void>((resolve, reject) => {
      ownerWs.addEventListener("open", () => resolve(), { once: true });
      ownerWs.addEventListener("error", () => reject(new Error("owner websocket failed to open")), { once: true });
    });

    await hostConnected.promise;

    coreLink = spawnHcLink({ hc: hcSession.hc, session: hcSession.name, env: hcSession.env });
    core = await HcConnection.open(coreLink);
  });

  afterAll(async () => {
    core?.close();
    coreLink?.close();
    ownerWs?.close();
    if (host !== undefined) await host.stop();
    if (hcSession !== undefined) await hcSession.dispose();
    running?.close();
    if (rootDir !== "") rmSync(rootDir, { recursive: true, force: true });
  });

  test("completes ChatGPT-style OAuth 2.1 + real mesh join + hc tools/call + revoke + COOP headers on one port", async () => {
    // 0. Health endpoints & COOP header isolation.
    const health = await fetch(`${running.url}/healthz`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as Record<string, unknown>;
    expect(healthJson["ok"]).toBe(true);
    expect(healthJson["service"]).toBe("doriface-web");

    const mcpHealth = await fetch(`${running.url}/healthz/mcp`);
    expect(mcpHealth.status).toBe(200);
    expect(await mcpHealth.json()).toEqual({ ok: true, enabled: true });

    const rootPage = await fetch(`${running.url}/`, { headers: { Accept: "text/html" } });
    expect(rootPage.status).toBe(200);
    expect(rootPage.headers.get("cross-origin-opener-policy")).toBe("same-origin");

    const authPage = await fetch(`${running.url}/oauth/authorize?client_id=probe`);
    expect(authPage.status).toBe(200);
    expect(authPage.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");
    expect(await authPage.text()).toContain("Doriterm OAuth SPA");

    const unknownWellKnown = await fetch(`${running.url}/.well-known/no-such-endpoint`);
    expect(unknownWellKnown.status).toBe(404);

    // 1. Unauthenticated POST /mcp returns 401 + WWW-Authenticate.
    const unauth = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );

    // 2. OAuth discovery (RFC 9728 + RFC 8414).
    const prRes = await fetch(`${running.url}/.well-known/oauth-protected-resource/mcp`);
    expect(prRes.status).toBe(200);
    const pr = (await prRes.json()) as Record<string, unknown>;
    expect(pr["resource"]).toBe(`${ORIGIN}/mcp`);
    expect(pr["authorization_servers"]).toEqual([ORIGIN]);

    const asRes = await fetch(`${running.url}/.well-known/oauth-authorization-server`);
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as Record<string, unknown>;
    expect(asMeta["issuer"]).toBe(ORIGIN);
    expect(asMeta["registration_endpoint"]).toBe(`${ORIGIN}/oauth/register`);
    expect(asMeta["authorization_response_iss_parameter_supported"]).toBe(true);
    expect(asMeta["code_challenge_methods_supported"]).toEqual(["S256"]);

    // 3. Dynamic Client Registration (public client -> 201, no client_secret).
    const regRes = await fetch(`${running.url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get("cache-control")).toBe("no-store");
    const reg = (await regRes.json()) as Record<string, unknown>;
    expect(typeof reg["client_id"]).toBe("string");
    expect("client_secret" in reg).toBe(false);
    const clientId = String(reg["client_id"]);

    // 4. Host generates single-use client mesh invite via `doriface-mesh-offer (client: true)`.
    const offerRequestId = `mcp-e2e-${crypto.randomUUID().slice(0, 8)}`;
    const offerReady = waitForDoc(core, MESH_OFFER_DOC, (value) => {
      const parsed = parseMeshOfferDoc(value);
      return parsed !== undefined && parsed.request === offerRequestId && "link" in parsed;
    });
    const offerDoc = await core.call("doc.get", { name: MESH_OFFER_DOC });
    await core.call("doc.set", {
      name: MESH_OFFER_DOC,
      value: { request: offerRequestId, client: true },
      version: offerDoc.version,
    });
    const answeredOffer = parseMeshOfferDoc(await offerReady);
    expect(answeredOffer !== undefined && "link" in answeredOffer).toBe(true);
    const inviteLink = answeredOffer !== undefined && "link" in answeredOffer ? answeredOffer.link : "";
    expect(inviteLink).toContain("m=1");

    // 5. Gateway dials host over the single-port relay (`POST /oauth/authorize/dial`).
    const pkce = pkcePair();
    const state = "selfhost-e2e-state";
    const dialRes = await fetch(`${running.url}/oauth/authorize/dial`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        clientId,
        redirectUri: REDIRECT_URI,
        codeChallenge: pkce.challenge,
        codeChallengeMethod: "S256",
        state,
        scope: "read",
        resource: `${ORIGIN}/mcp`,
        deviceName: "chatgpt-mcp",
        invite: { kind: "link", link: inviteLink },
        autoConfirm: true,
      }),
    });
    expect(dialRes.status).toBe(200);
    const dial = (await dialRes.json()) as {
      readonly sessionId: string;
      readonly deviceName: string;
      readonly nonce: string;
      readonly code: string;
      readonly hostId: string;
      readonly fingerprint: string;
      readonly needsConfirm: boolean;
    };
    expect(dial.deviceName).toBe("chatgpt-mcp");
    expect(dial.needsConfirm).toBe(false);
    expect(dial.code).toMatch(/^\d{3} \d{3}$/u);

    // 6. Wait for pending join on host's `doriface-mesh` status doc and approve via `doriface-mesh-approve`.
    await waitForDoc(core, MESH_STATUS_DOC, (value) => {
      const status = parseMeshStatus(value);
      return status?.pending?.some((item) => item.nonce === dial.nonce && item.code === dial.code) === true;
    });

    const approvalSettled = waitForDoc(
      core,
      MESH_APPROVAL_DOC,
      (value) => isJsonObject(value) && value["approve"] === dial.nonce && value["decided"] === true,
    );
    const approvalDoc = await core.call("doc.get", { name: MESH_APPROVAL_DOC });
    await core.call("doc.set", {
      name: MESH_APPROVAL_DOC,
      value: { approve: dial.nonce, code: dial.code },
      version: approvalDoc.version,
    });
    await approvalSettled;

    // 7. Poll `GET /oauth/authorize/status` until approved, verifying RFC 9207 `iss` and `state`.
    const statusBody = await waitForApprovedStatus(running.url, dial.sessionId);
    expect(statusBody.status).toBe("approved");
    expect(typeof statusBody.redirectUrl).toBe("string");
    expect(typeof statusBody.deviceId).toBe("string");
    const callbackUrl = new URL(statusBody.redirectUrl ?? "");
    expect(`${callbackUrl.origin}${callbackUrl.pathname}`).toBe(REDIRECT_URI);
    expect(callbackUrl.searchParams.get("state")).toBe(state);
    expect(callbackUrl.searchParams.get("iss")).toBe(ORIGIN);
    const authCode = callbackUrl.searchParams.get("code") ?? "";
    expect(authCode.length).toBeGreaterThan(10);
    const deviceId = statusBody.deviceId ?? "";

    // 8. Exchange authorization code with PKCE S256 (`POST /oauth/token`).
    const tokenRes = await fetch(`${running.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        code_verifier: pkce.verifier,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        resource: `${ORIGIN}/mcp`,
      }),
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get("cache-control")).toBe("no-store");
    const tokens = (await tokenRes.json()) as {
      readonly access_token: string;
      readonly refresh_token: string;
      readonly token_type: string;
    };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.access_token.startsWith("dori_at_")).toBe(true);
    expect(tokens.refresh_token.startsWith("dori_rt_")).toBe(true);

    const authHeaders = {
      Authorization: `Bearer ${tokens.access_token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    // 9. MCP Streamable HTTP: initialize -> notifications/initialized (202) -> tools/list -> tools/call.
    const initRes = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "ChatGPT", version: "1.0" } },
      }),
    });
    expect(initRes.status).toBe(200);
    const sessionHeader = initRes.headers.get("mcp-session-id") ?? "";
    expect(sessionHeader.length).toBeGreaterThan(0);
    const initJson = (await initRes.json()) as { readonly result: { readonly protocolVersion: string } };
    expect(initJson.result.protocolVersion).toBe("2025-11-25");

    const sessionHeaders = { ...authHeaders, "Mcp-Session-Id": sessionHeader };

    const notifyRes = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifyRes.status).toBe(202);
    expect(await notifyRes.text()).toBe("");

    const listRes = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      readonly result: { readonly tools: readonly { readonly name: string }[] };
    };
    const toolNames = listJson.result.tools.map((tool) => tool.name);
    expect(toolNames).toContain("list_machines");
    expect(toolNames).toContain("exec_command");

    // 10. Real `list_machines` over E2EE `stream: "hc"` with `online: true` from single-port relay hook.
    const machinesRes = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_machines", arguments: {} },
      }),
    });
    expect(machinesRes.status).toBe(200);
    const machinesJson = (await machinesRes.json()) as {
      readonly result: { readonly content: readonly { readonly text: string }[]; readonly isError?: boolean };
    };
    expect(machinesJson.result.isError).not.toBe(true);
    const machinesPayload = JSON.parse(machinesJson.result.content[0]?.text ?? "{}") as {
      readonly machines: readonly { readonly hostId: string; readonly online: boolean | null }[];
    };
    expect(machinesPayload.machines.length).toBeGreaterThanOrEqual(1);
    expect(machinesPayload.machines.some((machine) => machine.online === true)).toBe(true);

    // 11. Real `exec_command` executes on the real `doriface-host` + `hc` without `host mcp on`.
    const marker = `dori-selfhost-mcp-${crypto.randomUUID().slice(0, 8)}`;
    const execRes = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "exec_command", arguments: { command: `printf '%s' ${marker}` } },
      }),
    });
    expect(execRes.status).toBe(200);
    const execJson = (await execRes.json()) as {
      readonly result: { readonly content: readonly { readonly text: string }[]; readonly isError?: boolean };
    };
    expect(execJson.result.isError).not.toBe(true);
    const execPayload = JSON.parse(execJson.result.content[0]?.text ?? "{}") as {
      readonly stdout: string;
      readonly exitCode: number;
    };
    expect(execPayload.exitCode).toBe(0);
    expect(execPayload.stdout).toBe(marker);

    // Double-check local host MCP switch remained off the entire time.
    expect(new McpSwitch(hostStateDir).enabled()).toBe(false);

    // 12. Revoke MCP device (`POST /oauth/devices/:id/revoke`) -> subsequent `POST /mcp` returns 401.
    const revokeRes = await fetch(`${running.url}/oauth/devices/${encodeURIComponent(deviceId)}/revoke`, {
      method: "POST",
      headers: { Origin: ORIGIN },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await fetch(`${running.url}/mcp`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }),
    });
    expect(afterRevoke.status).toBe(401);
  });
});
