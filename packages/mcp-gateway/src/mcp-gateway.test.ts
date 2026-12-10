import { ProcessLink } from "@doriface/client/process-link";
import {
  base64urlDecode,
  base64urlEncode,
  buildPairingDeepLink,
  CloseCode,
  createPairingOffer,
  generateHostIdentity,
  pairingSlotOf,
  rawStaticKey,
  secureLink,
  SessionKind,
  type ByteLink,
  type HostIdentity,
  type PairingOffer,
} from "@doriface/crypto";
import { hashOf, meshIdOf, signCard, signRecord, verifyCard, type Signed } from "@doriface/mesh";
import { cardBodyFor, INVITER_EXPECTS, joinCode, joinCommit, MeshLines, recordLines } from "@doriface/mesh/join";
import { pairSlotStatement } from "@doriface/relay-client";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMcpGateway,
  MCP_SERVER_INSTRUCTIONS,
  MCP_SKILL_MANUAL_MD,
  MCP_SKILL_PROMPT_NAME,
  MCP_SKILL_RESOURCE_URI,
  meshLineHostId,
  parseMcpGatewayConfig,
  touchesState,
  type McpGateway,
} from "./index.ts";
import { mintToken, unwrapDeviceKeys, wrapDeviceKeys } from "./envelope.ts";

setDefaultTimeout(30_000);

const UTF8 = new TextEncoder();
const HC_BIN = process.env["HC_BIN"] || Bun.which("hc") || `${process.env["HOME"] ?? ""}/.local/bin/hc`;
const shellQuote = (v: string): string => `'${v.replaceAll("'", `'\\''`)}'`;

function pkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64urlEncode(sha256(UTF8.encode(verifier)));
  return { verifier, challenge };
}

interface PendingHostJoin {
  readonly nonce: string;
  readonly code: string;
  readonly hostId: string;
  readonly fingerprint: string;
  readonly name: string;
  approve(): void;
  deny(): void;
}

interface TestCluster {
  readonly server: Bun.Server<RelaySocketData>;
  readonly url: string;
  readonly origin: string;
  readonly dbPath: string;
  readonly workDir: string;
  readonly hostIdentity: HostIdentity;
  readonly hostName: string;
  readonly meshId: string;
  readonly gateway: McpGateway;
  createInvite(): { readonly offer: PairingOffer; readonly link: string };
  nextPendingJoin(): Promise<PendingHostJoin>;
  rosterLeaveCount(): number;
  close(): Promise<void>;
}

interface RelaySocketData {
  readonly hostId: string;
  onMessage?: ((bytes: Uint8Array) => void) | undefined;
  onClosed?: ((code: number, reason: string) => void) | undefined;
}

function bridgeLinks(a: ByteLink, b: ByteLink): void {
  a.onData((bytes) => b.send(bytes));
  b.onData((bytes) => a.send(bytes));
  a.onClose((err) => b.close(err ? CloseCode.UnknownDevice : 1000, err?.message));
  b.onClose((err) => a.close(err ? CloseCode.UnknownDevice : 1000, err?.message));
}

function installEchoAgentTemplate(rootDir: string, configHome: string, name = "echo-agent"): void {
  const scriptPath = join(rootDir, `${name}.sh`);
  writeFileSync(
    scriptPath,
    [
      "#!/bin/sh",
      "printf '\\033]7501;state=idle\\007'",
      "while IFS= read -r line; do",
      '  case "$line" in',
      "    *BLOCK*)",
      "      printf '\\033]7501;state=working\\007'",
      "      printf '\\033]7501;state=blocked:kind=permission\\007'",
      "      printf 'BLOCKED_NOW\\n'",
      "      ;;",
      "    *)",
      "      printf '\\033]7501;state=working\\007'",
      "      printf 'ECHO:%s\\n' \"$line\"",
      "      printf '\\033]7501;state=idle\\007'",
      "      ;;",
      "  esac",
      "done",
      "",
    ].join("\n"),
  );
  chmodSync(scriptPath, 0o755);
  const templatesDir = join(configHome, "herdr-core", "templates");
  mkdirSync(templatesDir, { recursive: true });
  writeFileSync(
    join(templatesDir, `${name}.md`),
    [
      "---",
      `name: ${name}`,
      "description: Echoes input lines with OSC 7501 status transitions",
      `command: ${scriptPath}`,
      "---",
      "You are an echo agent for integration tests.",
      "",
    ].join("\n"),
  );
}

async function startTestCluster(options?: { readonly sseKeepaliveMs?: number }): Promise<TestCluster> {
  const rootDir = mkdtempSync(join(tmpdir(), "dori-mcp-gw-"));
  const dbPath = join(rootDir, "mcp.sqlite");
  const workDir = join(rootDir, "work");
  mkdirSync(workDir, { recursive: true });
  const hcConfigHome = join(rootDir, "hc-config");
  installEchoAgentTemplate(rootDir, hcConfigHome);
  const hcSocket = join(rootDir, "hc.sock");
  const hcSessionName = `mcp-gw-${crypto.randomUUID().slice(0, 8)}`;
  const hcEnv: Record<string, string | undefined> = {
    ...process.env,
    HC_SESSION: hcSessionName,
    HC_SOCKET: hcSocket,
    XDG_CONFIG_HOME: hcConfigHome,
    XDG_STATE_HOME: join(rootDir, "hc-state"),
    XDG_RUNTIME_DIR: join(rootDir, "hc-run"),
  };

  const hostIdentity = generateHostIdentity();
  const hostName = "alpha-box";
  const hostSignPub = base64urlEncode(hostIdentity.sign.publicKey);
  const foundCard = signCard(
    cardBodyFor(
      { hostId: hostIdentity.hostId, sign: hostIdentity.sign, noisePub: hostIdentity.noise.publicKey },
      { name: hostName, hcId: "hc-alpha-1" },
      { mesh: "-", inviter: "-", kind: "machine" },
    ),
    hostIdentity.sign.secretKey,
  );
  const foundRecord = signRecord(
    {
      v: 2,
      mesh: "-",
      type: "found",
      by: hostSignPub,
      n: 1,
      prev: [],
      subject: { card: foundCard },
    },
    hostIdentity.sign.secretKey,
  );
  const meshId = meshIdOf(foundRecord);
  const records: Signed[] = [foundRecord];
  let recordCounter = 1;
  const admittedClients = new Set<string>();
  let currentOffer: PairingOffer | undefined;
  let rosterLeaves = 0;

  const pendingJoinQueue: PendingHostJoin[] = [];
  let pendingWaiter: PromiseWithResolvers<PendingHostJoin> | undefined;

  const pushPendingJoin = (pending: PendingHostJoin): void => {
    if (pendingWaiter !== undefined) {
      const waiter = pendingWaiter;
      pendingWaiter = undefined;
      waiter.resolve(pending);
    } else {
      pendingJoinQueue.push(pending);
    }
  };

  const hostProcesses = new Set<ProcessLink>();

  async function acceptHostLink(hostEnd: ByteLink): Promise<void> {
    let secure;
    try {
      secure = await secureLink(hostEnd, {
        role: "responder",
        hostId: hostIdentity.hostId,
        staticKey: rawStaticKey(hostIdentity.noise),
        authorize: (hello) => {
          if (hello.kind === SessionKind.Session) {
            const key = base64urlEncode(hello.remoteStatic);
            if (!admittedClients.has(key))
              return { accept: false, closeCode: CloseCode.UnknownDevice, reason: "unknown device" };
            return { accept: true };
          }
          if (currentOffer === undefined) {
            return { accept: false, closeCode: CloseCode.UnknownDevice, reason: "no pairing pending" };
          }
          if (hello.kind === SessionKind.PairLink) {
            return { accept: true, secret: { mode: "link", linkSecret: currentOffer.linkSecret } };
          }
          if (hello.kind === SessionKind.PairCode) {
            return { accept: true, secret: { mode: "code", code: currentOffer.code } };
          }
          return { accept: false, closeCode: CloseCode.UnknownDevice, reason: "unsupported kind" };
        },
      });
    } catch {
      return;
    }

    if (secure.stream === "mesh") {
      const lines = new MeshLines(secure, INVITER_EXPECTS);
      try {
        const Ni = crypto.getRandomValues(new Uint8Array(32));
        const commit = joinCommit(secure.handshakeHash, Ni);
        const nonce = base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
        lines.send({ t: "offer", mesh: meshId, inviter: hostSignPub, nonce, commit });
        const reply = await lines.next();
        if (reply.t !== "card" || reply.sas === undefined) {
          lines.refuse(CloseCode.UnknownDevice, "expected card with sas");
          return;
        }
        const card = verifyCard({ body: reply.body, sig: reply.sig });
        if (card === undefined || card.kind !== "client") {
          lines.refuse(CloseCode.UnknownDevice, "invalid client card");
          return;
        }
        const code = joinCode(secure.handshakeHash, Ni, base64urlDecode(reply.sas));
        lines.expect("confirm", "abort", "refused");
        lines.send({ t: "reveal", Ni: base64urlEncode(Ni) });

        const decision = Promise.withResolvers<"approved" | "denied">();
        const hexDigest = Array.from(sha256(base64urlDecode(card.noisePub)).subarray(0, 20), (b) =>
          b.toString(16).padStart(2, "0"),
        )
          .join("")
          .toUpperCase();
        const fingerprint = hexDigest.match(/.{4}/gu)?.join(" ") ?? hexDigest;
        pushPendingJoin({
          nonce,
          code,
          hostId: card.hostId,
          fingerprint,
          name: card.name,
          approve: () => decision.resolve("approved"),
          deny: () => decision.resolve("denied"),
        });

        const [confirmLine, ownerDecision] = await Promise.all([lines.next(), decision.promise]);
        if (confirmLine.t !== "confirm" || ownerDecision !== "approved") {
          lines.refuse(CloseCode.UnknownDevice, "the join was denied on the inviting member");
          return;
        }
        recordCounter += 1;
        const prev = [hashOf(records[records.length - 1] ?? foundRecord)];
        const admitRecord = signRecord(
          {
            v: 2,
            mesh: meshId,
            type: "admit",
            by: hostSignPub,
            n: recordCounter,
            prev,
            subject: { card: { body: reply.body, sig: reply.sig } },
          },
          hostIdentity.sign.secretKey,
        );
        records.push(admitRecord);
        admittedClients.add(card.noisePub);
        currentOffer = undefined;
        for (const line of recordLines(records)) lines.send(line);
        lines.send({ t: "done", mesh: meshId });
        lines.close(1000, "welcomed");
      } catch {
        lines.close(CloseCode.UnknownDevice, "join error");
      }
      return;
    }

    if (secure.stream === "roster") {
      const lines = new MeshLines(secure, ["card", "leave", "resume"]);
      try {
        const nonce = base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
        lines.send({ t: "offer", mesh: meshId, inviter: hostSignPub, nonce });
        const reply = await lines.next();
        if (reply.t === "leave") {
          rosterLeaves += 1;
          admittedClients.delete(base64urlEncode(secure.remoteStatic));
          lines.send({ t: "done", mesh: meshId });
        }
      } finally {
        lines.close(1000, "roster done");
      }
      return;
    }

    if (secure.stream === "hc" || secure.stream === undefined) {
      const proc = Bun.spawn([HC_BIN, "connect", "--session", hcSessionName], {
        env: hcEnv,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const hcLink = new ProcessLink(proc);
      hostProcesses.add(hcLink);
      hcLink.onClose(() => hostProcesses.delete(hcLink));
      bridgeLinks(secure, hcLink);
    }
  }

  let gatewayRef: McpGateway | undefined;

  const server = Bun.serve<RelaySocketData>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255,
    async fetch(request, bunServer): Promise<Response | undefined> {
      const url = new URL(request.url);

      if (url.pathname.startsWith("/v1/pair/")) {
        const slot = url.pathname.slice("/v1/pair/".length);
        if (currentOffer === undefined || pairingSlotOf(currentOffer.code) !== slot) {
          return new Response("not found", { status: 404 });
        }
        const statement = pairSlotStatement(slot, hostIdentity.noise.publicKey, currentOffer.expiresAt);
        const slotSig = ed25519.sign(statement, hostIdentity.sign.secretKey);
        return Response.json({
          hostId: hostIdentity.hostId,
          noiseStaticPub: base64urlEncode(hostIdentity.noise.publicKey),
          signPub: base64urlEncode(hostIdentity.sign.publicKey),
          expiresAt: currentOffer.expiresAt,
          slotSig: base64urlEncode(slotSig),
        });
      }

      if (url.pathname.startsWith("/v1/client/")) {
        const hostId = url.pathname.slice("/v1/client/".length);
        if (hostId !== hostIdentity.hostId) return new Response("offline", { status: 404 });
        const upgraded = bunServer.upgrade(request, { data: { hostId } });
        if (upgraded) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }

      const gw = gatewayRef;
      if (gw !== undefined) {
        const handled = await gw.handleFetch(request);
        if (handled !== undefined) return handled;
      }
      return new Response("spa-fallback", { status: 200 });
    },
    websocket: {
      open(ws): void {
        const dataListeners = new Set<(bytes: Uint8Array) => void>();
        const closeListeners = new Set<(error: Error | undefined) => void>();
        let closed = false;
        const link: ByteLink = {
          send(bytes): void {
            if (closed) return;
            ws.sendBinary(bytes);
          },
          onData(listener): () => void {
            dataListeners.add(listener);
            return () => dataListeners.delete(listener);
          },
          onClose(listener): () => void {
            closeListeners.add(listener);
            return () => closeListeners.delete(listener);
          },
          close(code, reason): void {
            if (closed) return;
            closed = true;
            try {
              ws.close(code ?? 1000, reason ?? "");
            } catch {
              // Already closed.
            }
          },
        };
        ws.data.onMessage = (bytes) => {
          for (const listener of dataListeners) listener(bytes);
        };
        ws.data.onClosed = (code, reason) => {
          if (closed) return;
          closed = true;
          const err = code === 1000 ? undefined : new Error(`closed ${code}: ${reason}`);
          for (const listener of closeListeners) listener(err);
        };
        void acceptHostLink(link);
      },
      message(ws, message): void {
        if (typeof message === "string") {
          if (message === "ping") ws.sendText("pong");
          return;
        }
        const bytes = new Uint8Array(message);
        ws.data.onMessage?.(bytes);
      },
      close(ws, code, reason): void {
        ws.data.onClosed?.(code, reason);
      },
    },
  });

  const url = `http://127.0.0.1:${server.port}`;
  const origin = "https://dori.ninehills.tech";
  const gateway = createMcpGateway({
    origin,
    dbPath,
    localRelayUrl: url,
    accessTokenTtlSec: 3600,
    refreshTokenTtlSec: 86_400,
    authCodeTtlSec: 120,
    sseKeepaliveMs: options?.sseKeepaliveMs ?? 20_000,
    jsonTimeoutCapSec: 85,
    checkOnlineHost: (id) => id === hostIdentity.hostId,
  });
  gatewayRef = gateway;

  return {
    server,
    url,
    origin,
    dbPath,
    workDir,
    hostIdentity,
    hostName,
    meshId,
    gateway,
    createInvite() {
      currentOffer = createPairingOffer();
      const link = buildPairingDeepLink({
        hostId: hostIdentity.hostId,
        noiseStaticPub: hostIdentity.noise.publicKey,
        signPub: hostIdentity.sign.publicKey,
        linkSecret: currentOffer.linkSecret,
        relayUrl: origin,
        mesh: true,
      });
      return { offer: currentOffer, link };
    },
    nextPendingJoin() {
      const queued = pendingJoinQueue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      pendingWaiter = Promise.withResolvers<PendingHostJoin>();
      return pendingWaiter.promise;
    },
    rosterLeaveCount: () => rosterLeaves,
    async close() {
      gateway.close();
      for (const proc of hostProcesses) proc.close();
      server.stop(true);
      try {
        const probe = await Bun.connect({ unix: hcSocket, socket: { data: () => {} } });
        probe.end();
        const stopper = Bun.spawn([HC_BIN, "connect", "--session", hcSessionName], {
          env: hcEnv,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
        });
        stopper.stdin.write(UTF8.encode('{"jsonrpc":"2.0","id":1,"method":"server.stop"}\n'));
        await stopper.stdin.flush();
        await stopper.stdin.end();
        await stopper.exited;
      } catch {
        // Core was not running or already stopped.
      }
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

async function pollStatusUntilApproved(
  baseUrl: string,
  sessionId: string,
): Promise<{
  readonly status: string;
  readonly redirectUrl?: string;
  readonly deviceId?: string;
}> {
  const step = async (
    remaining: number,
  ): Promise<{
    readonly status: string;
    readonly redirectUrl?: string;
    readonly deviceId?: string;
  }> => {
    const res = await fetch(`${baseUrl}/oauth/authorize/status?sessionId=${encodeURIComponent(sessionId)}`);
    const body = (await res.json()) as {
      readonly status: string;
      readonly redirectUrl?: string;
      readonly deviceId?: string;
    };
    if (body.status !== "pending" || remaining <= 0) return body;
    await Bun.readableStreamToText(
      new ReadableStream({
        start(c) {
          c.close();
        },
      }),
    );
    return step(remaining - 1);
  };
  return step(500);
}

describe("config & crypto primitives", () => {
  test("parseMcpGatewayConfig is disabled by default and parses explicit env overrides", () => {
    const defaults = {
      origin: "https://dori.ninehills.tech/",
      dataDir: "/tmp/dori",
      localRelayUrl: "http://127.0.0.1:8092/",
    };
    expect(parseMcpGatewayConfig({}, defaults)).toBeUndefined();
    expect(parseMcpGatewayConfig({ SELFHOST_MCP_ENABLED: "0" }, defaults)).toBeUndefined();

    const parsed = parseMcpGatewayConfig(
      { SELFHOST_MCP_ENABLED: "1", MCP_ACCESS_TOKEN_TTL_SEC: "1800", MCP_SSE_KEEPALIVE_MS: "15000" },
      defaults,
    );
    expect(parsed).toEqual({
      origin: "https://dori.ninehills.tech",
      dbPath: "/tmp/dori/mcp.sqlite",
      localRelayUrl: "http://127.0.0.1:8092",
      accessTokenTtlSec: 1800,
      refreshTokenTtlSec: 30 * 24 * 3600,
      authCodeTtlSec: 120,
      sseKeepaliveMs: 15_000,
      jsonTimeoutCapSec: 85,
    });
  });

  test("token key envelope round-trips and fails on wrong secret, wrong grantId, or tampering", () => {
    const token = mintToken("access");
    const signPriv = crypto.getRandomValues(new Uint8Array(32));
    const noisePriv = crypto.getRandomValues(new Uint8Array(32));
    const envelope = wrapDeviceKeys({ signPriv, noisePriv }, token.secretBytes, token.id);

    const unwrapped = unwrapDeviceKeys(envelope, token.secretBytes, token.id);
    expect(unwrapped).toBeDefined();
    expect(unwrapped?.signPriv).toEqual(signPriv);
    expect(unwrapped?.noisePriv).toEqual(noisePriv);

    expect(unwrapDeviceKeys(envelope, crypto.getRandomValues(new Uint8Array(32)), token.id)).toBeUndefined();
    expect(unwrapDeviceKeys(envelope, token.secretBytes, "other-grant-id")).toBeUndefined();
    expect(unwrapDeviceKeys(`${envelope.slice(0, -2)}AA`, token.secretBytes, token.id)).toBeUndefined();
  });

  test("touchesState blocks doriface-host state paths, NFKC look-alikes, relative traversals, and symlinks", () => {
    expect(touchesState("~/.local/state/doriface-host/mesh.json")).toBe(true);
    expect(touchesState("/home/alice/.local/state/doriface-host-dev/identity.json")).toBe(true);
    expect(touchesState("/Users/alice/Library/Application Support/doriface-host/devices.json")).toBe(true);
    expect(touchesState("../.local/state/doriface-host/mesh.json", "/home/alice/work")).toBe(true);
    expect(touchesState("/home/alice/.local/state/doriface-ho\u017Ft/mesh.json")).toBe(true);
    expect(touchesState("/tmp/safe-project/README.md")).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "dori-state-link-"));
    try {
      const fakeState = join(dir, ".local", "state", "doriface-host");
      const linkPath = join(dir, "innocent-link");
      symlinkSync(fakeState, linkPath);
      expect(touchesState(linkPath)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("meshLineHostId extracts hostId from mesh via targets and ignores non-mesh machines", () => {
    const hostId = "nbp6a7lyfls3qzfzgorrslvgx4";
    expect(
      meshLineHostId({
        via: true,
        target: `exec '/Users/alice/.local/bin/doriface-host' connect --mesh --state-dir '/Users/alice/Library/Application Support/doriface-host' ${hostId}`,
      }),
    ).toBe(hostId);
    expect(
      meshLineHostId({
        via: true,
        target: `'/opt/doriface-host' connect --mesh --state-dir '/Users/Alice'\\''s Mac/doriface-host' ${hostId}`,
      }),
    ).toBe(hostId);
    expect(
      meshLineHostId({
        via: true,
        target: `"C:\\Users\\alice\\doriface-host.exe" connect --mesh --state-dir "C:\\Users\\alice\\AppData\\Local\\doriface-host" ${hostId}`,
      }),
    ).toBe(hostId);
    expect(meshLineHostId({ via: true, target: `doriface-host connect --mesh ${hostId}` })).toBe(hostId);
    expect(meshLineHostId({ via: false, target: `doriface-host connect --mesh ${hostId}` })).toBeUndefined();
    expect(meshLineHostId({ target: `doriface-host connect --mesh ${hostId}` })).toBeUndefined();
    expect(
      meshLineHostId({
        via: true,
        target: `exec '/opt/doriface-host' connect --attached --state-dir '/state' ${hostId} devbox`,
      }),
    ).toBeUndefined();
    expect(meshLineHostId({ via: true, target: "ssh -J bastion devbox" })).toBeUndefined();
    expect(meshLineHostId({ via: true, target: "doriface-host connect --mesh not-a-host-id" })).toBeUndefined();
  });
});

describe("MCP Gateway full E2E integration (zero mock, real Noise + Mesh + hc)", () => {
  let cluster: TestCluster;
  let chatgptClientId = "";
  let chatgptAccessToken = "";
  let chatgptRefreshToken = "";

  beforeAll(async () => {
    cluster = await startTestCluster({ sseKeepaliveMs: 40 });
  });

  afterAll(async () => {
    await cluster.close();
  });

  test("Case A (ChatGPT): OAuth discovery -> DCR -> Mesh join ceremony -> envelope zero plaintext -> real hc tools & state block", async () => {
    // 1. Unauthenticated /mcp returns 401 + WWW-Authenticate + CORS
    const unauth = await fetch(`${cluster.url}/mcp`, { method: "POST", body: "{}" });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${cluster.origin}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(unauth.headers.get("access-control-expose-headers")).toContain("Mcp-Session-Id");
    expect(unauth.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");

    // 2. Protected resource & OIDC discovery
    const prRes = await fetch(`${cluster.url}/.well-known/oauth-protected-resource`);
    expect(prRes.status).toBe(200);
    const pr = (await prRes.json()) as Record<string, unknown>;
    expect(pr["resource"]).toBe(`${cluster.origin}/mcp`);
    expect(pr["authorization_servers"]).toEqual([cluster.origin]);
    expect(pr["resource_name"]).toBe("Doriterm");
    expect(pr["logo_uri"]).toBe(`${cluster.origin}/icon-192.png`);
    expect(pr["service_documentation"]).toBe(`${cluster.origin}/get`);

    const oidcRes = await fetch(`${cluster.url}/.well-known/openid-configuration`);
    expect(oidcRes.status).toBe(200);
    const oidc = (await oidcRes.json()) as Record<string, unknown>;
    expect(oidc["issuer"]).toBe(cluster.origin);
    expect(oidc["authorization_response_iss_parameter_supported"]).toBe(true);
    expect(oidc["code_challenge_methods_supported"]).toEqual(["S256"]);
    expect(oidc["logo_uri"]).toBe(`${cluster.origin}/icon-192.png`);
    expect(oidc["service_documentation"]).toBe(`${cluster.origin}/get`);

    const jwksRes = await fetch(`${cluster.url}/.well-known/jwks.json`);
    expect(jwksRes.status).toBe(200);
    expect(await jwksRes.json()).toEqual({ keys: [] });

    // 3. DCR (public client: token_endpoint_auth_method="none" MUST omit client_secret)
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const regRes = await fetch(`${cluster.url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get("cache-control")).toBe("no-store");
    const reg = (await regRes.json()) as Record<string, unknown>;
    expect(typeof reg["client_id"]).toBe("string");
    expect("client_secret" in reg).toBe(false);
    expect("client_secret_expires_at" in reg).toBe(false);
    const clientId = String(reg["client_id"]);

    // 4. /oauth/authorize/info tolerates trailing slash on resource
    const pkce = pkcePair();
    const state = "chatgpt-state-123";
    const infoQuery = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      state,
      scope: "read",
      resource: `${cluster.origin}/mcp/`,
    });
    const infoRes = await fetch(`${cluster.url}/oauth/authorize/info?${infoQuery.toString()}`);
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as Record<string, unknown>;
    expect(info["ok"]).toBe(true);
    expect(info["suggestedDeviceName"]).toBe("chatgpt-mcp");
    expect(info["resource"]).toBe(`${cluster.origin}/mcp`);
    expect(info["pinnedMeshId"]).toBeNull();

    // 5. Dial inviter using real deep link & approve on host
    const { link } = cluster.createInvite();
    const pendingPromise = cluster.nextPendingJoin();
    const dialRes = await fetch(`${cluster.url}/oauth/authorize/dial`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId,
        redirectUri,
        codeChallenge: pkce.challenge,
        codeChallengeMethod: "S256",
        state,
        scope: "read",
        resource: `${cluster.origin}/mcp/`,
        deviceName: "chatgpt-mcp",
        invite: { kind: "link", link },
      }),
    });
    expect(dialRes.status).toBe(200);
    const dial = (await dialRes.json()) as Record<string, unknown>;
    expect(dial["needsConfirm"]).toBe(true);
    expect(dial["meshId"]).toBe(cluster.meshId);
    expect(typeof dial["code"]).toBe("string");

    const hostPending = await pendingPromise;
    expect(hostPending.code).toBe(String(dial["code"]));
    expect(hostPending.nonce).toBe(String(dial["nonce"]));
    expect(hostPending.hostId).toBe(String(dial["hostId"]));
    expect(hostPending.fingerprint).toBe(String(dial["fingerprint"]));
    expect(hostPending.name).toBe("chatgpt-mcp");

    const confirmRes = await fetch(`${cluster.url}/oauth/authorize/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: dial["sessionId"] }),
    });
    expect(confirmRes.status).toBe(200);
    hostPending.approve();

    const status = await pollStatusUntilApproved(cluster.url, String(dial["sessionId"]));
    expect(status.status).toBe("approved");
    expect(status.redirectUrl).toBeDefined();
    const callbackUrl = new URL(status.redirectUrl ?? "");
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
    expect(callbackUrl.searchParams.get("state")).toBe(state);
    expect(callbackUrl.searchParams.get("iss")).toBe(cluster.origin);
    const authCode = callbackUrl.searchParams.get("code") ?? "";
    expect(authCode.length).toBeGreaterThan(20);

    // 6. Exchange authorization_code with PKCE S256
    const tokenRes = await fetch(`${cluster.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code: authCode,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
        resource: `${cluster.origin}/mcp/`,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as Record<string, unknown>;
    const accessToken = String(tokens["access_token"]);
    const refreshToken = String(tokens["refresh_token"]);
    chatgptClientId = clientId;
    chatgptAccessToken = accessToken;
    chatgptRefreshToken = refreshToken;
    expect(accessToken.startsWith("dori_at_")).toBe(true);
    expect(refreshToken.startsWith("dori_rt_")).toBe(true);
    expect(tokens["token_type"]).toBe("Bearer");

    // 7. Verify zero plaintext secrets/keys on SQLite disk
    const rawDbText = readFileSync(cluster.dbPath).toString("latin1");
    const accessSecretPart = accessToken.split(".")[1] ?? "";
    const refreshSecretPart = refreshToken.split(".")[1] ?? "";
    expect(rawDbText.includes(accessSecretPart)).toBe(false);
    expect(rawDbText.includes(refreshSecretPart)).toBe(false);
    const inspectDb = new Database(cluster.dbPath, { readonly: true });
    const grantRow = inspectDb
      .query<{ key_envelope: string }, []>("SELECT key_envelope FROM oauth_grants LIMIT 1")
      .get();
    expect(grantRow?.key_envelope).toBeDefined();
    expect(grantRow?.key_envelope.includes("signPriv")).toBe(false);
    inspectDb.close();

    // 8. Streamable HTTP MCP: initialize -> notifications/initialized (202) -> tools/list -> tools/call
    const initRes = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "chatgpt", version: "1" } },
      }),
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id") ?? "";
    expect(sessionId).not.toBe("");
    expect(initRes.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    const initRpc = (await initRes.json()) as {
      readonly result: {
        readonly capabilities: {
          readonly tools: { readonly listChanged: boolean };
          readonly resources: { readonly subscribe: boolean; readonly listChanged: boolean };
          readonly prompts: { readonly listChanged: boolean };
        };
        readonly instructions: string;
        readonly serverInfo: {
          readonly name: string;
          readonly title: string;
          readonly websiteUrl: string;
          readonly icons: ReadonlyArray<{
            readonly src: string;
            readonly mimeType: string;
            readonly sizes: readonly string[];
          }>;
        };
      };
    };
    expect(initRpc.result.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      prompts: { listChanged: false },
    });
    expect(initRpc.result.instructions).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(initRpc.result.instructions).toContain("list_templates");
    expect(initRpc.result.instructions).toContain("--no-daemon");
    expect(initRpc.result.instructions).toContain("blocked");
    expect(initRpc.result.instructions).toContain(MCP_SKILL_RESOURCE_URI);
    expect(initRpc.result.serverInfo.name).toBe("doriface-mcp-gateway");
    expect(initRpc.result.serverInfo.title).toBe("Doriterm");
    expect(initRpc.result.serverInfo.websiteUrl).toBe(cluster.origin);
    expect(initRpc.result.serverInfo.icons).toEqual([
      { src: `${cluster.origin}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] },
      { src: `${cluster.origin}/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] },
      { src: `${cluster.origin}/icon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
    ]);

    const notifRes = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "Mcp-Session-Id": sessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);
    expect(await notifRes.text()).toBe("");

    const postMcpRpc = async (body: Record<string, unknown>) => {
      const res = await fetch(`${cluster.url}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Mcp-Session-Id": sessionId,
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };

    // Resources & Prompts exposure (Layer 2 & Layer 3 skill delivery)
    const resourcesList = (await postMcpRpc({ id: 201, method: "resources/list" })) as {
      readonly result: { readonly resources: ReadonlyArray<{ readonly uri: string; readonly mimeType: string }> };
    };
    expect(resourcesList.result.resources).toHaveLength(1);
    expect(resourcesList.result.resources[0]?.uri).toBe(MCP_SKILL_RESOURCE_URI);
    expect(resourcesList.result.resources[0]?.mimeType).toBe("text/markdown");

    const resourceRead = (await postMcpRpc({
      id: 202,
      method: "resources/read",
      params: { uri: MCP_SKILL_RESOURCE_URI },
    })) as {
      readonly result: {
        readonly contents: ReadonlyArray<{ readonly uri: string; readonly mimeType: string; readonly text: string }>;
      };
    };
    expect(resourceRead.result.contents).toEqual([
      { uri: MCP_SKILL_RESOURCE_URI, mimeType: "text/markdown", text: MCP_SKILL_MANUAL_MD },
    ]);

    const unknownResource = (await postMcpRpc({
      id: 203,
      method: "resources/read",
      params: { uri: "doriterm://skill/missing.md" },
    })) as { readonly error: { readonly code: number; readonly message: string } };
    expect(unknownResource.error.code).toBe(-32602);

    const promptsList = (await postMcpRpc({ id: 204, method: "prompts/list" })) as {
      readonly result: { readonly prompts: ReadonlyArray<{ readonly name: string }> };
    };
    expect(promptsList.result.prompts).toHaveLength(1);
    expect(promptsList.result.prompts[0]?.name).toBe(MCP_SKILL_PROMPT_NAME);

    const promptGet = (await postMcpRpc({
      id: 205,
      method: "prompts/get",
      params: { name: MCP_SKILL_PROMPT_NAME },
    })) as {
      readonly result: {
        readonly description: string;
        readonly messages: ReadonlyArray<{
          readonly role: string;
          readonly content: { readonly type: string; readonly text: string };
        }>;
      };
    };
    expect(promptGet.result.description.length).toBeGreaterThan(0);
    expect(promptGet.result.messages).toEqual([{ role: "user", content: { type: "text", text: MCP_SKILL_MANUAL_MD } }]);

    const unknownPrompt = (await postMcpRpc({
      id: 206,
      method: "prompts/get",
      params: { name: "nonexistent" },
    })) as { readonly error: { readonly code: number; readonly message: string } };
    expect(unknownPrompt.error.code).toBe(-32602);

    const listRes = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "Mcp-Session-Id": sessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(listRes.status).toBe(200);
    const listRpc = (await listRes.json()) as {
      readonly result: {
        readonly tools: ReadonlyArray<{
          readonly name: string;
          readonly inputSchema: {
            readonly properties?: Readonly<Record<string, unknown>>;
            readonly required?: readonly string[];
          };
          readonly annotations: { readonly readOnlyHint: boolean };
        }>;
      };
    };
    const toolNames = listRpc.result.tools.map((t) => t.name);
    expect(toolNames).toHaveLength(14);
    expect(toolNames).toEqual([
      "list_machines",
      "list_templates",
      "list_terminals",
      "get_terminal",
      "read_terminal",
      "run_terminal",
      "exec_command",
      "send_terminal",
      "wait_terminal",
      "manage_terminal",
      "read_file",
      "write_file",
      "edit_file",
      "search_files",
    ]);
    expect(listRpc.result.tools.find((t) => t.name === "list_machines")?.annotations.readOnlyHint).toBe(true);
    expect(listRpc.result.tools.find((t) => t.name === "list_templates")?.annotations.readOnlyHint).toBe(true);
    expect(listRpc.result.tools.find((t) => t.name === "get_terminal")?.annotations.readOnlyHint).toBe(true);
    expect(listRpc.result.tools.find((t) => t.name === "exec_command")?.annotations.readOnlyHint).toBe(false);
    const runToolDef = listRpc.result.tools.find((t) => t.name === "run_terminal");
    expect(runToolDef?.inputSchema.required).toBeUndefined();
    expect(Object.keys(runToolDef?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["argv", "command", "wait", "timeoutSeconds", "rm", "keep"]),
    );
    const sendToolDef = listRpc.result.tools.find((t) => t.name === "send_terminal");
    expect(Object.keys(sendToolDef?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["wait", "timeoutSeconds", "force", "if"]),
    );
    const waitToolDef = listRpc.result.tools.find((t) => t.name === "wait_terminal");
    expect(Object.keys(waitToolDef?.inputSchema.properties ?? {})).toContain("output");

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${cluster.url}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Mcp-Session-Id": sessionId,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        readonly result: {
          readonly content: ReadonlyArray<{ readonly text: string }>;
          readonly isError: boolean;
          readonly structuredContent?: unknown;
        };
      };
      expect(rpc.result.structuredContent).toBeUndefined();
      return {
        isError: rpc.result.isError,
        data: JSON.parse(rpc.result.content[0]?.text ?? "{}") as Record<string, unknown>,
      };
    };

    const machines = await callTool(3, "list_machines", {});
    expect(machines.isError).toBe(false);
    expect(machines.data["meshId"]).toBe(cluster.meshId);

    const exec = await callTool(4, "exec_command", { command: "echo hello-from-real-hc" });
    expect(exec.isError).toBe(false);
    expect(exec.data["exitCode"]).toBe(0);
    expect(exec.data["stdout"]).toBe("hello-from-real-hc\n");

    const filePath = join(cluster.workDir, "sample.txt");
    const written = await callTool(5, "write_file", { path: filePath, content: "line one\nline two\n" });
    expect(written.isError).toBe(false);

    const edited = await callTool(6, "edit_file", {
      path: filePath,
      edits: [{ old: "line two", new: "line TWO" }],
    });
    expect(edited.isError).toBe(false);

    const read = await callTool(7, "read_file", { path: filePath });
    expect(read.isError).toBe(false);
    expect(read.data["text"]).toBe("line one\nline TWO\n");

    const searched = await callTool(8, "search_files", { action: "grep", path: cluster.workDir, pattern: "TWO" });
    expect(searched.isError).toBe(false);
    expect(Array.isArray(searched.data["matches"])).toBe(true);
    expect((searched.data["matches"] as unknown[]).length).toBe(1);

    const blocked = await callTool(9, "read_file", { path: "~/.local/state/doriface-host/mesh.json" });
    expect(blocked.isError).toBe(true);
    expect(String(blocked.data["message"])).toContain("prohibited");

    // Real terminal lifecycle: run_terminal -> list_terminals -> read_terminal -> manage_terminal (kill + rm)
    const startedTerm = await callTool(10, "run_terminal", {
      command: "echo term-ready && cat",
      name: "mcp-term-test",
    });
    expect(startedTerm.isError).toBe(false);
    const termAddress = String(startedTerm.data["address"]);
    expect(termAddress.length).toBeGreaterThan(0);

    const listedTerms = await callTool(11, "list_terminals", {});
    expect(listedTerms.isError).toBe(false);
    expect(Array.isArray(listedTerms.data["terminals"])).toBe(true);

    const readTerm = await callTool(12, "read_terminal", { terminal: termAddress, lines: 50 });
    expect(readTerm.isError).toBe(false);

    const killedTerm = await callTool(13, "manage_terminal", { action: "kill", terminal: termAddress });
    expect(killedTerm.isError).toBe(false);

    const removedTerm = await callTool(14, "manage_terminal", { action: "rm", terminal: termAddress });
    expect(removedTerm.isError).toBe(false);

    // Verify audit logs recorded both allow & deny
    const auditDb = new Database(cluster.dbPath, { readonly: true });
    const denyCount = auditDb
      .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM mcp_audit_logs WHERE decision = 'deny'")
      .get()?.c;
    const allowCount = auditDb
      .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM mcp_audit_logs WHERE decision = 'allow'")
      .get()?.c;
    auditDb.close();
    expect(denyCount).toBeGreaterThanOrEqual(1);
    expect(allowCount).toBeGreaterThanOrEqual(5);
  });

  test("Case A2 (hc --skill tools): real templates, argv launch, get_terminal, wait_terminal(output), and send_terminal(if/wait/force)", async () => {
    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${cluster.url}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${chatgptAccessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        readonly result: {
          readonly content: ReadonlyArray<{ readonly text: string }>;
          readonly isError: boolean;
        };
      };
      return {
        isError: rpc.result.isError,
        data: JSON.parse(rpc.result.content[0]?.text ?? "{}") as Record<string, unknown>,
      };
    };

    // 1. list_templates (single machine & cluster aggregate)
    const singleTemplates = await callTool(301, "list_templates", { machine: cluster.hostName });
    expect(singleTemplates.isError).toBe(false);
    expect(singleTemplates.data["machine"]).toBe(cluster.hostName);
    expect(singleTemplates.data["hostId"]).toBe(cluster.hostIdentity.hostId);
    const singleList = singleTemplates.data["templates"] as ReadonlyArray<{ readonly name: string }>;
    expect(singleList.some((t) => t.name === "echo-agent")).toBe(true);

    const clusterTemplates = await callTool(302, "list_templates", {});
    expect(clusterTemplates.isError).toBe(false);
    const templateMachines = clusterTemplates.data["machines"] as ReadonlyArray<{
      readonly machine: string;
      readonly hostId: string;
      readonly templates: ReadonlyArray<{ readonly name: string }>;
    }>;
    expect(templateMachines).toHaveLength(1);
    expect(templateMachines[0]?.machine).toBe(cluster.hostName);
    expect(templateMachines[0]?.templates.some((t) => t.name === "echo-agent")).toBe(true);

    // 2. run_terminal validation: mutually exclusive argv & command, empty argv, non-string argv
    const bothArgs = await callTool(303, "run_terminal", { argv: ["echo", "hi"], command: "echo hi" });
    expect(bothArgs.isError).toBe(true);
    expect(bothArgs.data["error"]).toBe("refused");

    const emptyArgv = await callTool(304, "run_terminal", { argv: [] });
    expect(emptyArgv.isError).toBe(true);
    expect(emptyArgv.data["error"]).toBe("refused");

    const badArgv = await callTool(305, "run_terminal", { argv: ["echo", 123] });
    expect(badArgv.isError).toBe(true);
    expect(badArgv.data["error"]).toBe("refused");

    // 3. run_terminal with argv launches real template & delivers first_message; get_terminal inspects details
    const templateRun = await callTool(306, "run_terminal", {
      argv: ["echo-agent", "first-task"],
      name: "echo-worker",
      cwd: cluster.workDir,
    });
    expect(templateRun.isError).toBe(false);
    expect(templateRun.data["template"]).toBe("echo-agent");
    expect((templateRun.data["first_message"] as { readonly sent?: boolean } | undefined)?.sent).toBe(true);
    const workerAddr = String(templateRun.data["address"]);

    // Wait for first turn to settle so status returns to idle
    const firstTurnWait = await callTool(307, "wait_terminal", { terminal: workerAddr, timeoutSeconds: 10 });
    expect(firstTurnWait.isError).toBe(false);

    const inspected = await callTool(308, "get_terminal", { terminal: workerAddr });
    expect(inspected.isError).toBe(false);
    expect(inspected.data["machine"]).toBe(cluster.hostName);
    expect(inspected.data["hostId"]).toBe(cluster.hostIdentity.hostId);
    expect(inspected.data["state"]).toBe("live");
    expect(inspected.data["template"]).toBe("echo-agent");
    expect(inspected.data["foreground"]).toBeDefined();

    // 4. send_terminal: invalid `if` refused; valid `if: "idle"` + `wait: true` succeeds; `blocked` refuses without force and accepts force: true
    const invalidIf = await callTool(309, "send_terminal", {
      terminal: workerAddr,
      text: "bad-if",
      if: "blocked",
    });
    expect(invalidIf.isError).toBe(true);
    expect(invalidIf.data["error"]).toBe("refused");

    const followUp = await callTool(310, "send_terminal", {
      terminal: workerAddr,
      text: "second-turn",
      if: "idle",
      wait: true,
      timeoutSeconds: 10,
    });
    expect(followUp.isError).toBe(false);
    expect((followUp.data["wait"] as { readonly ended?: boolean } | undefined)?.ended).toBe(true);

    const triggerBlock = await callTool(311, "send_terminal", {
      terminal: workerAddr,
      text: "BLOCK",
      wait: true,
      timeoutSeconds: 10,
    });
    expect(triggerBlock.isError).toBe(false);
    expect((triggerBlock.data["wait"] as { readonly status?: string } | undefined)?.status).toBe("blocked");

    const blockedSend = await callTool(312, "send_terminal", {
      terminal: workerAddr,
      text: "unforced-reply",
    });
    expect(blockedSend.isError).toBe(true);
    expect(blockedSend.data["error"]).toBe("blocked");

    const forcedSend = await callTool(313, "send_terminal", {
      terminal: workerAddr,
      text: "approved-reply",
      force: true,
      wait: true,
      timeoutSeconds: 10,
    });
    expect(forcedSend.isError).toBe(false);
    expect((forcedSend.data["wait"] as { readonly ended?: boolean } | undefined)?.ended).toBe(true);

    // 5. wait_terminal with `output` matches readiness text printed after wait starts (zero sleep via SSE keepalive gate)
    const gateFile = join(cluster.workDir, "wait-output-gate.flag");
    const serverRun = await callTool(314, "run_terminal", {
      argv: ["sh", "-c", 'while [ ! -f "$1" ]; do :; done; printf "SERVER_READY_OK\\n"; exec cat', "sh", gateFile],
      name: "output-wait-worker",
      cwd: cluster.workDir,
    });
    expect(serverRun.isError).toBe(false);
    const serverAddr = String(serverRun.data["address"]);

    const waitSseRes = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${chatgptAccessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 315,
        method: "tools/call",
        params: {
          name: "wait_terminal",
          arguments: { terminal: serverAddr, output: "SERVER_READY_OK", timeoutSeconds: 10 },
        },
      }),
    });
    expect(waitSseRes.status).toBe(200);
    const waitReader = waitSseRes.body?.getReader();
    expect(waitReader).toBeDefined();
    let gateOpened = false;
    let sseBuf = "";
    const readWaitStream = async (): Promise<void> => {
      if (waitReader === undefined) return;
      const { done, value } = await waitReader.read();
      if (done) return;
      sseBuf += new TextDecoder().decode(value);
      if (!gateOpened && sseBuf.includes(": keepalive\n\n")) {
        gateOpened = true;
        writeFileSync(gateFile, "go");
      }
      return readWaitStream();
    };
    await readWaitStream();
    expect(gateOpened).toBe(true);
    const dataLine = sseBuf
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    expect(dataLine).toBeDefined();
    const waitRpc = JSON.parse(dataLine ?? "{}") as {
      readonly result: { readonly isError: boolean; readonly content: ReadonlyArray<{ readonly text: string }> };
    };
    expect(waitRpc.result.isError).toBe(false);
    const waitPayload = JSON.parse(waitRpc.result.content[0]?.text ?? "{}") as Record<string, unknown>;
    expect(waitPayload["ended"]).toBe(true);
    expect(waitPayload["reason"]).toBe("output");

    // Cleanup terminals started in this test
    expect((await callTool(316, "manage_terminal", { action: "kill", terminal: workerAddr })).isError).toBe(false);
    expect((await callTool(317, "manage_terminal", { action: "rm", terminal: workerAddr })).isError).toBe(false);
    expect((await callTool(318, "manage_terminal", { action: "kill", terminal: serverAddr })).isError).toBe(false);
    expect((await callTool(319, "manage_terminal", { action: "rm", terminal: serverAddr })).isError).toBe(false);
  });

  test("Case B (Claude.ai): 8-char code join + scope claudeai + confidential client + refresh rotation & replay revocation + GET 405 + SSE keepalive + DELETE", async () => {
    const prMcp = await fetch(`${cluster.url}/.well-known/oauth-protected-resource/mcp`);
    expect(prMcp.status).toBe(200);
    const asMeta = await fetch(`${cluster.url}/.well-known/oauth-authorization-server`);
    expect(asMeta.status).toBe(200);
    const asMetaJson = (await asMeta.json()) as Record<string, unknown>;
    expect(asMetaJson["logo_uri"]).toBe(`${cluster.origin}/icon-192.png`);
    expect(asMetaJson["service_documentation"]).toBe(`${cluster.origin}/get`);

    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await fetch(`${cluster.url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "claudeai",
        scope: "claudeai",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "client_secret_post",
      }),
    });
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as Record<string, unknown>;
    expect(typeof reg["client_secret"]).toBe("string");
    expect(reg["client_secret_expires_at"]).toBe(0);
    const clientId = String(reg["client_id"]);
    const clientSecret = String(reg["client_secret"]);

    // Join via 8-char pairing code; meshId is already pinned from Case A so needsConfirm=false!
    const { offer } = cluster.createInvite();
    const pkce = pkcePair();
    const pendingPromise = cluster.nextPendingJoin();
    const dialRes = await fetch(`${cluster.url}/oauth/authorize/dial`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId,
        redirectUri,
        codeChallenge: pkce.challenge,
        codeChallengeMethod: "S256",
        state: "claude-state",
        scope: "claudeai",
        deviceName: "claude-mcp",
        invite: { kind: "code", code: offer.code },
      }),
    });
    expect(dialRes.status).toBe(200);
    const dial = (await dialRes.json()) as Record<string, unknown>;
    expect(dial["needsConfirm"]).toBe(false);

    const hostPending = await pendingPromise;
    expect(hostPending.code).toBe(String(dial["code"]));
    hostPending.approve();

    const status = await pollStatusUntilApproved(cluster.url, String(dial["sessionId"]));
    expect(status.status).toBe("approved");
    const code = new URL(status.redirectUrl ?? "").searchParams.get("code") ?? "";

    const tokenRes = await fetch(`${cluster.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const first = (await tokenRes.json()) as { readonly access_token: string; readonly refresh_token: string };

    // Rotate refresh token once
    const rotRes = await fetch(`${cluster.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: first.refresh_token,
      }),
    });
    expect(rotRes.status).toBe(200);
    const rotated = (await rotRes.json()) as { readonly access_token: string; readonly refresh_token: string };
    expect(rotated.access_token).not.toBe(first.access_token);
    expect(rotated.refresh_token).not.toBe(first.refresh_token);

    // Authenticated GET /mcp -> 405 Method Not Allowed
    const getRes = await fetch(`${cluster.url}/mcp`, {
      method: "GET",
      headers: { Authorization: `Bearer ${rotated.access_token}` },
    });
    expect(getRes.status).toBe(405);

    // SSE tool call emits : keepalive before finishing when command waits for our trigger file
    const gateFile = join(cluster.workDir, "sse-release.flag");
    const sseRes = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${rotated.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "exec_command",
          arguments: { command: `while [ ! -f "${gateFile}" ]; do :; done; echo sse-stream-ok` },
        },
      }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseSessionId = sseRes.headers.get("mcp-session-id") ?? "";
    const reader = sseRes.body?.getReader();
    expect(reader).toBeDefined();
    let seenKeepalive = false;
    let accumulated = "";
    const readSse = async (): Promise<void> => {
      if (reader === undefined) return;
      const { done, value } = await reader.read();
      if (done) return;
      accumulated += new TextDecoder().decode(value);
      if (!seenKeepalive && accumulated.includes(": keepalive\n\n")) {
        seenKeepalive = true;
        writeFileSync(gateFile, "go");
      }
      return readSse();
    };
    await readSse();
    expect(seenKeepalive).toBe(true);
    expect(accumulated).toContain("event: message\n");
    expect(accumulated).toContain("sse-stream-ok");

    // DELETE /mcp destroys session; reuse returns 404
    const delRes = await fetch(`${cluster.url}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${rotated.access_token}`, "Mcp-Session-Id": sseSessionId },
    });
    expect(delRes.status).toBe(204);

    const afterDel = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${rotated.access_token}`,
        "Content-Type": "application/json",
        "Mcp-Session-Id": sseSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "ping" }),
    });
    expect(afterDel.status).toBe(404);

    // Replaying the old refresh token revokes the entire token family
    const replayRes = await fetch(`${cluster.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: first.refresh_token,
      }),
    });
    expect(replayRes.status).toBe(400);

    const revokedAfterReplay = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${rotated.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 12, method: "ping" }),
    });
    expect(revokedAfterReplay.status).toBe(401);
  });

  test("Case C (Cursor / Local IDE): redirect_uri allow/deny matrix, resource validation, and deny callback", async () => {
    const validRes = await fetch(`${cluster.url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Cursor",
        token_endpoint_auth_method: "none",
        redirect_uris: [
          "http://localhost:8787/callback",
          "http://127.0.0.1:4321/cb",
          "http://[::1]:9000/cb",
          "cursor://anysphere.cursor-mcp/oauth/callback",
        ],
      }),
    });
    expect(validRes.status).toBe(201);
    const validClient = (await validRes.json()) as { readonly client_id: string };

    const invalidUris = [
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "file:///etc/passwd",
      "http://evil.example/cb",
      "https://chatgpt.com/cb#frag",
      "https://127.0.0.1/cb",
      `${cluster.origin}/cb`,
    ];
    const results = await Promise.all(
      invalidUris.map((uri) =>
        fetch(`${cluster.url}/oauth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client_name: "Evil", redirect_uris: [uri], token_endpoint_auth_method: "none" }),
        }),
      ),
    );
    for (const res of results) expect(res.status).toBe(400);

    // Unregistered redirect_uri rejected
    const pkce = pkcePair();
    const badRedirect = await fetch(
      `${cluster.url}/oauth/authorize/info?` +
        new URLSearchParams({
          client_id: validClient.client_id,
          redirect_uri: "http://localhost:9999/other",
          response_type: "code",
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
        }).toString(),
    );
    expect(badRedirect.status).toBe(400);

    // Third-party resource rejected with invalid_target
    const badResource = await fetch(
      `${cluster.url}/oauth/authorize/info?` +
        new URLSearchParams({
          client_id: validClient.client_id,
          redirect_uri: "cursor://anysphere.cursor-mcp/oauth/callback",
          response_type: "code",
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          resource: "https://other.example/mcp",
        }).toString(),
    );
    expect(badResource.status).toBe(400);
    expect(((await badResource.json()) as Record<string, unknown>)["error"]).toBe("invalid_target");

    // Deny produces redirectUrl with access_denied + iss
    const denyRes = await fetch(`${cluster.url}/oauth/authorize/deny`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: validClient.client_id,
        redirectUri: "cursor://anysphere.cursor-mcp/oauth/callback",
        state: "cur-state",
      }),
    });
    expect(denyRes.status).toBe(200);
    const denyBody = (await denyRes.json()) as { readonly redirectUrl: string };
    const denyUrl = new URL(denyBody.redirectUrl);
    expect(denyUrl.searchParams.get("error")).toBe("access_denied");
    expect(denyUrl.searchParams.get("state")).toBe("cur-state");
    expect(denyUrl.searchParams.get("iss")).toBe(cluster.origin);
  });

  test("Case D (Routing, CSRF & Device Revocation): unknown /.well-known 404, SPA passthrough, same-origin guard, and immediate revoke", async () => {
    const unknownWk = await fetch(`${cluster.url}/.well-known/foo`);
    expect(unknownWk.status).toBe(404);
    expect(unknownWk.headers.get("content-type")).toContain("application/json");

    // /oauth/authorize itself returns undefined from gateway (handled by SPA)
    const spaFallback = await fetch(`${cluster.url}/oauth/authorize?client_id=x`);
    expect(spaFallback.status).toBe(200);
    expect(await spaFallback.text()).toBe("spa-fallback");

    // Cross-origin request to /oauth/devices rejected
    const crossOrigin = await fetch(`${cluster.url}/oauth/devices`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(crossOrigin.status).toBe(403);

    // List devices and revoke the first active device (chatgpt-mcp)
    const listRes = await fetch(`${cluster.url}/oauth/devices`);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      readonly devices: ReadonlyArray<{
        readonly deviceId: string;
        readonly displayName: string;
        readonly revokedAt: string | null;
      }>;
    };
    const chatgptDevice = listed.devices.find((d) => d.displayName === "chatgpt-mcp");
    expect(chatgptDevice).toBeDefined();
    expect(chatgptDevice?.revokedAt).toBeNull();

    const leavesBefore = cluster.rosterLeaveCount();
    const revokeRes = await fetch(`${cluster.url}/oauth/devices/${chatgptDevice?.deviceId}/revoke`, {
      method: "POST",
    });
    expect(revokeRes.status).toBe(200);
    expect(cluster.rosterLeaveCount()).toBe(leavesBefore + 1);

    // Revoked device's access token immediately returns 401 and refresh token fails
    const postRevokeMcp = await fetch(`${cluster.url}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${chatgptAccessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping" }),
    });
    expect(postRevokeMcp.status).toBe(401);

    const postRevokeRefresh = await fetch(`${cluster.url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: chatgptClientId,
        refresh_token: chatgptRefreshToken,
      }),
    });
    expect(postRevokeRefresh.status).toBe(400);

    // Confirm envelope wiped in SQLite
    const db = new Database(cluster.dbPath, { readonly: true });
    const remaining = db
      .query<{ key_envelope: string }, [string]>("SELECT key_envelope FROM oauth_grants WHERE device_id = ?")
      .all(chatgptDevice?.deviceId ?? "");
    db.close();
    expect(remaining.every((r) => r.key_envelope === "")).toBe(true);
  });

  test("Case E (Mesh alias dedup): real hc mesh-line alias los02-<prefix> is deduplicated in list_machines & list_terminals while non-mesh SSH is kept", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "dori-mcp-dedup-"));
    const dbPath = join(rootDir, "mcp.sqlite");
    const stateDir = join(rootDir, "doriface-state");
    const binDir = join(rootDir, "bin");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const makeHcEnv = (tag: string, extra?: Record<string, string>) => {
      const sessionName = `mcp-dedup-${tag}-${crypto.randomUUID().slice(0, 8)}`;
      const socket = join(rootDir, `${tag}.sock`);
      const configHome = join(rootDir, `${tag}-config`);
      const env: Record<string, string | undefined> = {
        ...process.env,
        HC_SESSION: sessionName,
        HC_SOCKET: socket,
        XDG_CONFIG_HOME: configHome,
        XDG_STATE_HOME: join(rootDir, `${tag}-state`),
        XDG_RUNTIME_DIR: join(rootDir, `${tag}-run`),
        ...extra,
      };
      return { sessionName, socket, configHome, env };
    };

    const los02Hc = makeHcEnv("los02");
    const sshBoxHc = makeHcEnv("sshbox");
    installEchoAgentTemplate(rootDir, los02Hc.configHome, "los02-echo");

    const execHcScript = (target: ReturnType<typeof makeHcEnv>): string => {
      const vars = [
        `HC_SESSION=${shellQuote(target.sessionName)}`,
        `HC_SOCKET=${shellQuote(target.socket)}`,
        `XDG_STATE_HOME=${shellQuote(target.env["XDG_STATE_HOME"] ?? "")}`,
        `XDG_RUNTIME_DIR=${shellQuote(target.env["XDG_RUNTIME_DIR"] ?? "")}`,
      ].join(" ");
      return `#!/bin/sh\nexec env ${vars} ${shellQuote(HC_BIN)} connect --session ${shellQuote(target.sessionName)}\n`;
    };

    const dorifaceHostWrapper = join(binDir, "doriface-host");
    writeFileSync(dorifaceHostWrapper, execHcScript(los02Hc));
    chmodSync(dorifaceHostWrapper, 0o755);

    const sshShim = join(binDir, "ssh");
    writeFileSync(sshShim, execHcScript(sshBoxHc));
    chmodSync(sshShim, 0o755);

    const macHc = makeHcEnv("mac", {
      HC_SSH: sshShim,
      PATH: `${binDir}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
    });
    installEchoAgentTemplate(rootDir, macHc.configHome, "mac-echo");

    const macIdentity = generateHostIdentity();
    const los02Identity = generateHostIdentity();
    const aliasName = `los02-${los02Identity.hostId.slice(0, 4)}`;

    const runHcCmd = async (hc: ReturnType<typeof makeHcEnv>, args: readonly string[]): Promise<string> => {
      const proc = Bun.spawn([HC_BIN, ...args], { env: hc.env, stdout: "pipe", stderr: "pipe" });
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      if (code !== 0) throw new Error(`hc ${args.join(" ")} failed (${code}): ${stderr.trim()}`);
      return stdout;
    };

    const stopHc = async (hc: ReturnType<typeof makeHcEnv>): Promise<void> => {
      try {
        const probe = await Bun.connect({ unix: hc.socket, socket: { data: () => {} } });
        probe.end();
        const stopper = Bun.spawn([HC_BIN, "connect", "--session", hc.sessionName], {
          env: hc.env,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
        });
        stopper.stdin.write(UTF8.encode('{"jsonrpc":"2.0","id":1,"method":"server.stop"}\n'));
        await stopper.stdin.flush();
        await stopper.stdin.end();
        await stopper.exited;
      } catch {
        // Core was not running or already stopped.
      }
    };

    const hostProcesses = new Set<ProcessLink>();
    let gateway: McpGateway | undefined;
    let server: Bun.Server<RelaySocketData> | undefined;

    try {
      // Pre-start los02 & ssh-box cores, then register los02-<prefix> (mesh via) and ssh-box (non-mesh SSH) on mac's real hc core.
      await runHcCmd(los02Hc, ["server", "start"]);
      await runHcCmd(sshBoxHc, ["server", "start"]);
      await runHcCmd(macHc, [
        "machine",
        "add",
        "--name",
        aliasName,
        "--via",
        `exec ${shellQuote(dorifaceHostWrapper)} connect --mesh --state-dir ${shellQuote(stateDir)} ${los02Identity.hostId}`,
      ]);
      await runHcCmd(macHc, ["machine", "add", "ssh-box", "--name", "ssh-box"]);

      // Confirm mac's real hc machine.list actually has both los02-<prefix> (via: true) and ssh-box (non-mesh).
      const rawMachineList = JSON.parse(await runHcCmd(macHc, ["machine", "ls", "--json"])) as {
        readonly machines: ReadonlyArray<{ readonly name: string; readonly via?: boolean; readonly target: string }>;
      };
      expect(rawMachineList.machines.some((m) => m.name === aliasName && m.via === true)).toBe(true);
      expect(rawMachineList.machines.some((m) => m.name === "ssh-box" && m.via !== true)).toBe(true);

      // Build real signed Mesh records with both `mac` (founder) and `los02` (admitted member).
      const macSignPub = base64urlEncode(macIdentity.sign.publicKey);
      const macCard = signCard(
        cardBodyFor(
          { hostId: macIdentity.hostId, sign: macIdentity.sign, noisePub: macIdentity.noise.publicKey },
          { name: "mac", hcId: "hc-mac-1" },
          { mesh: "-", inviter: "-", kind: "machine" },
        ),
        macIdentity.sign.secretKey,
      );
      const foundRecord = signRecord(
        {
          v: 2,
          mesh: "-",
          type: "found",
          by: macSignPub,
          n: 1,
          prev: [],
          subject: { card: macCard },
        },
        macIdentity.sign.secretKey,
      );
      const meshId = meshIdOf(foundRecord);
      const los02Card = signCard(
        cardBodyFor(
          { hostId: los02Identity.hostId, sign: los02Identity.sign, noisePub: los02Identity.noise.publicKey },
          { name: "los02", hcId: "hc-los02-1" },
          { mesh: meshId, inviter: macSignPub, kind: "machine" },
        ),
        los02Identity.sign.secretKey,
      );
      const admitLos02 = signRecord(
        {
          v: 2,
          mesh: meshId,
          type: "admit",
          by: macSignPub,
          n: 2,
          prev: [hashOf(foundRecord)],
          subject: { card: los02Card },
        },
        macIdentity.sign.secretKey,
      );
      const records: Signed[] = [foundRecord, admitLos02];
      let recordCounter = 2;
      const admittedClients = new Set<string>();
      const offer = createPairingOffer();

      const hostsById = new Map<string, { readonly identity: HostIdentity; readonly hc: ReturnType<typeof makeHcEnv> }>(
        [
          [macIdentity.hostId, { identity: macIdentity, hc: macHc }],
          [los02Identity.hostId, { identity: los02Identity, hc: los02Hc }],
        ],
      );

      async function acceptHostLink(hostId: string, hostEnd: ByteLink): Promise<void> {
        const host = hostsById.get(hostId);
        if (host === undefined) return;
        let secure;
        try {
          secure = await secureLink(hostEnd, {
            role: "responder",
            hostId: host.identity.hostId,
            staticKey: rawStaticKey(host.identity.noise),
            authorize: (hello) => {
              if (hello.kind === SessionKind.Session) {
                const key = base64urlEncode(hello.remoteStatic);
                if (!admittedClients.has(key)) {
                  return { accept: false, closeCode: CloseCode.UnknownDevice, reason: "unknown device" };
                }
                return { accept: true };
              }
              if (hello.kind === SessionKind.PairLink) {
                return { accept: true, secret: { mode: "link", linkSecret: offer.linkSecret } };
              }
              return { accept: false, closeCode: CloseCode.UnknownDevice, reason: "unsupported kind" };
            },
          });
        } catch {
          return;
        }

        if (secure.stream === "mesh") {
          const lines = new MeshLines(secure, INVITER_EXPECTS);
          try {
            const Ni = crypto.getRandomValues(new Uint8Array(32));
            const commit = joinCommit(secure.handshakeHash, Ni);
            const nonce = base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
            lines.send({ t: "offer", mesh: meshId, inviter: macSignPub, nonce, commit });
            const reply = await lines.next();
            if (reply.t !== "card" || reply.sas === undefined) {
              lines.refuse(CloseCode.UnknownDevice, "expected card with sas");
              return;
            }
            const card = verifyCard({ body: reply.body, sig: reply.sig });
            if (card === undefined || card.kind !== "client") {
              lines.refuse(CloseCode.UnknownDevice, "invalid client card");
              return;
            }
            lines.expect("confirm", "abort", "refused");
            lines.send({ t: "reveal", Ni: base64urlEncode(Ni) });
            const confirmLine = await lines.next();
            if (confirmLine.t !== "confirm") {
              lines.refuse(CloseCode.UnknownDevice, "denied");
              return;
            }
            recordCounter += 1;
            const prev = [hashOf(records[records.length - 1] ?? foundRecord)];
            const admitClient = signRecord(
              {
                v: 2,
                mesh: meshId,
                type: "admit",
                by: macSignPub,
                n: recordCounter,
                prev,
                subject: { card: { body: reply.body, sig: reply.sig } },
              },
              macIdentity.sign.secretKey,
            );
            records.push(admitClient);
            admittedClients.add(card.noisePub);
            for (const line of recordLines(records)) lines.send(line);
            lines.send({ t: "done", mesh: meshId });
            lines.close(1000, "welcomed");
          } catch {
            lines.close(CloseCode.UnknownDevice, "join error");
          }
          return;
        }

        if (secure.stream === "hc" || secure.stream === undefined) {
          const proc = Bun.spawn([HC_BIN, "connect", "--session", host.hc.sessionName], {
            env: host.hc.env,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          });
          const hcLink = new ProcessLink(proc);
          hostProcesses.add(hcLink);
          hcLink.onClose(() => hostProcesses.delete(hcLink));
          bridgeLinks(secure, hcLink);
        }
      }

      server = Bun.serve<RelaySocketData>({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 255,
        async fetch(request, bunServer): Promise<Response | undefined> {
          const url = new URL(request.url);
          if (url.pathname.startsWith("/v1/client/")) {
            const hostId = url.pathname.slice("/v1/client/".length);
            if (!hostsById.has(hostId)) return new Response("offline", { status: 404 });
            const upgraded = bunServer.upgrade(request, { data: { hostId } });
            if (upgraded) return undefined;
            return new Response("upgrade failed", { status: 400 });
          }
          if (gateway !== undefined) {
            const handled = await gateway.handleFetch(request);
            if (handled !== undefined) return handled;
          }
          return new Response("not found", { status: 404 });
        },
        websocket: {
          open(ws): void {
            const dataListeners = new Set<(bytes: Uint8Array) => void>();
            const closeListeners = new Set<(error: Error | undefined) => void>();
            let closed = false;
            const link: ByteLink = {
              send(bytes): void {
                if (closed) return;
                ws.sendBinary(bytes);
              },
              onData(listener): () => void {
                dataListeners.add(listener);
                return () => dataListeners.delete(listener);
              },
              onClose(listener): () => void {
                closeListeners.add(listener);
                return () => closeListeners.delete(listener);
              },
              close(code, reason): void {
                if (closed) return;
                closed = true;
                try {
                  ws.close(code ?? 1000, reason ?? "");
                } catch {
                  // Already closed.
                }
              },
            };
            ws.data.onMessage = (bytes) => {
              for (const listener of dataListeners) listener(bytes);
            };
            ws.data.onClosed = (code, reason) => {
              if (closed) return;
              closed = true;
              const err = code === 1000 ? undefined : new Error(`closed ${code}: ${reason}`);
              for (const listener of closeListeners) listener(err);
            };
            void acceptHostLink(ws.data.hostId, link);
          },
          message(ws, message): void {
            if (typeof message === "string") {
              if (message === "ping") ws.sendText("pong");
              return;
            }
            ws.data.onMessage?.(new Uint8Array(message));
          },
          close(ws, code, reason): void {
            ws.data.onClosed?.(code, reason);
          },
        },
      });

      const baseUrl = `http://127.0.0.1:${server.port}`;
      const origin = "https://dori.ninehills.tech";
      gateway = createMcpGateway({
        origin,
        dbPath,
        localRelayUrl: baseUrl,
        accessTokenTtlSec: 3600,
        refreshTokenTtlSec: 86_400,
        authCodeTtlSec: 120,
        sseKeepaliveMs: 20_000,
        jsonTimeoutCapSec: 85,
        checkOnlineHost: (id) => hostsById.has(id),
      });

      const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
      const regRes = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "ChatGPT",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
        }),
      });
      expect(regRes.status).toBe(201);
      const clientId = String(((await regRes.json()) as Record<string, unknown>)["client_id"]);

      const pkce = pkcePair();
      const inviteLink = buildPairingDeepLink({
        hostId: macIdentity.hostId,
        noiseStaticPub: macIdentity.noise.publicKey,
        signPub: macIdentity.sign.publicKey,
        linkSecret: offer.linkSecret,
        relayUrl: origin,
        mesh: true,
      });
      const dialRes = await fetch(`${baseUrl}/oauth/authorize/dial`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId,
          redirectUri,
          codeChallenge: pkce.challenge,
          codeChallengeMethod: "S256",
          state: "dedup-state",
          scope: "read",
          resource: `${origin}/mcp`,
          deviceName: "chatgpt-dedup",
          invite: { kind: "link", link: inviteLink },
        }),
      });
      expect(dialRes.status).toBe(200);
      const dial = (await dialRes.json()) as Record<string, unknown>;
      const confirmRes = await fetch(`${baseUrl}/oauth/authorize/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: dial["sessionId"] }),
      });
      expect(confirmRes.status).toBe(200);

      const status = await pollStatusUntilApproved(baseUrl, String(dial["sessionId"]));
      expect(status.status).toBe("approved");
      const authCode = new URL(status.redirectUrl ?? "").searchParams.get("code") ?? "";

      const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: authCode,
          redirect_uri: redirectUri,
          code_verifier: pkce.verifier,
          resource: `${origin}/mcp`,
        }),
      });
      expect(tokenRes.status).toBe(200);
      const accessToken = String(((await tokenRes.json()) as Record<string, unknown>)["access_token"]);

      const callTool = async (id: number, toolName: string, toolArgs: Record<string, unknown>) => {
        const res = await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: toolName, arguments: toolArgs },
          }),
        });
        expect(res.status).toBe(200);
        const rpc = (await res.json()) as {
          readonly result: { readonly content: ReadonlyArray<{ readonly text: string }>; readonly isError: boolean };
        };
        return {
          isError: rpc.result.isError,
          data: JSON.parse(rpc.result.content[0]?.text ?? "{}") as Record<string, unknown>,
        };
      };

      // 1. list_machines: `mac` and `los02` (mesh) + `ssh-box` (non-mesh hc); NO `los02-<prefix>` duplicate, NO `local`.
      const listed = await callTool(1, "list_machines", {});
      expect(listed.isError).toBe(false);
      const machines = listed.data["machines"] as ReadonlyArray<{
        readonly name: string;
        readonly hostId?: string;
        readonly source: string;
      }>;
      expect(machines.map((m) => m.name)).toEqual(["mac", "los02", "ssh-box"]);
      expect(machines.find((m) => m.name === "los02")?.hostId).toBe(los02Identity.hostId);
      expect(machines.find((m) => m.name === "los02")?.source).toBe("mesh");
      expect(machines.find((m) => m.name === "ssh-box")?.source).toBe("hc");
      expect(machines.some((m) => m.name === aliasName)).toBe(false);
      expect(machines.some((m) => m.name.toLowerCase() === "local")).toBe(false);

      // 2. list_terminals: real terminal on los02 is visible through mac's `los02-<prefix>` mesh line AND directly on los02;
      //    cluster-wide list_terminals must normalize & deduplicate it by hostId to a single `los02/<addr>` entry.
      const los02Run = await callTool(2, "run_terminal", {
        machine: "los02",
        command: "echo los02-ready && cat",
        name: "los02-only-term",
      });
      expect(los02Run.isError).toBe(false);
      const los02Addr = String(los02Run.data["address"]);

      const macRun = await callTool(3, "run_terminal", {
        machine: "mac",
        command: "echo mac-ready && cat",
        name: "mac-only-term",
      });
      expect(macRun.isError).toBe(false);
      const macAddr = String(macRun.data["address"]);

      // Confirm mac's real hc terminal.list genuinely exposes los02's terminal via the `los02-<prefix>` mesh alias.
      const rawMacTerms = JSON.parse(await runHcCmd(macHc, ["ls", "--json"])) as {
        readonly terminals: ReadonlyArray<{ readonly address: string }>;
      };
      expect(rawMacTerms.terminals.some((t) => t.address === `${aliasName}/${los02Addr}`)).toBe(true);

      const clusterTerms = await callTool(4, "list_terminals", {});
      expect(clusterTerms.isError).toBe(false);
      const terminals = clusterTerms.data["terminals"] as ReadonlyArray<{
        readonly address: string;
        readonly name?: string | null;
        readonly machine: string;
        readonly hostId: string;
        readonly clusterAddress: string;
      }>;
      const los02Matches = terminals.filter((t) => t.name === "los02-only-term");
      expect(los02Matches).toHaveLength(1);
      expect(los02Matches[0]?.machine).toBe("los02");
      expect(los02Matches[0]?.hostId).toBe(los02Identity.hostId);
      expect(los02Matches[0]?.clusterAddress).toBe(`los02/${los02Addr}`);
      expect(terminals.some((t) => t.clusterAddress.startsWith(`${aliasName}/`))).toBe(false);

      const macMatches = terminals.filter((t) => t.name === "mac-only-term");
      expect(macMatches).toHaveLength(1);
      expect(macMatches[0]?.machine).toBe("mac");
      expect(macMatches[0]?.clusterAddress).toBe(`mac/${macAddr}`);

      // Single-machine list_terminals on mac must not leak los02's terminal via the mesh-line alias.
      const macScopedTerms = await callTool(5, "list_terminals", { machine: "mac" });
      expect(macScopedTerms.isError).toBe(false);
      const macTerminals = macScopedTerms.data["terminals"] as ReadonlyArray<{
        readonly address: string;
        readonly name?: string | null;
      }>;
      expect(macTerminals.some((t) => t.name === "mac-only-term")).toBe(true);
      expect(macTerminals.some((t) => t.address.startsWith(`${aliasName}/`))).toBe(false);

      // 3. list_templates across multi-host mesh aggregates both mac and los02 templates concurrently.
      const multiTemplates = await callTool(6, "list_templates", {});
      expect(multiTemplates.isError).toBe(false);
      const multiMachines = multiTemplates.data["machines"] as ReadonlyArray<{
        readonly machine: string;
        readonly templates: ReadonlyArray<{ readonly name: string }>;
      }>;
      expect(multiMachines.find((m) => m.machine === "mac")?.templates.some((t) => t.name === "mac-echo")).toBe(true);
      expect(multiMachines.find((m) => m.machine === "los02")?.templates.some((t) => t.name === "los02-echo")).toBe(
        true,
      );
    } finally {
      gateway?.close();
      for (const proc of hostProcesses) proc.close();
      server?.stop(true);
      await Promise.all([stopHc(macHc), stopHc(los02Hc), stopHc(sshBoxHc)]);
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
