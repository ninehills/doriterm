import { buildPairingDeepLink, buildPairingUrl, fingerprintOf, generateHostIdentity } from "@doriface/crypto";
import { MESH_APPROVAL_DOC, MESH_OFFER_DOC } from "@doriface/protocol";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConnectionState } from "../connection/store.ts";
import { anotherJoin, pendingOf, thisComputer } from "../mesh/this-computer.test-support.ts";
import { isDeniedNavigation } from "../pwa/navigation-denylist.ts";
import {
  OAuthAuthorizeView,
  type OAuthAuthorizeController,
  useOAuthAuthorize,
  type UseOAuthAuthorizeOptions,
} from "./oauth-authorize.tsx";
import { createOAuthApi, parseOAuthInvite, PERMISSION_SUMMARY } from "./oauth-client.ts";

const view = { HTMLIFrameElement: function NoFrame() {}, document: { activeElement: null } };
const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  addEventListener() {},
  removeEventListener() {},
  ownerDocument: { addEventListener() {}, removeEventListener() {}, defaultView: view },
} as unknown as Element;

const VALID_SEARCH =
  "?response_type=code&client_id=client_chatgpt&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=st_abc&scope=mcp&resource=https%3A%2F%2Fdori.ninehills.tech%2Fmcp";

const UNCONFIGURED: ConnectionState = { phase: "unconfigured" };

function sampleLinks() {
  const host = generateHostIdentity();
  const base = {
    hostId: host.hostId,
    noiseStaticPub: host.noise.publicKey,
    signPub: host.sign.publicKey,
    linkSecret: new Uint8Array(32).fill(9),
    relayUrl: "wss://dori.ninehills.tech",
  };
  return {
    meshWeb: buildPairingUrl({ ...base, webOrigin: "https://dori.ninehills.tech", mesh: true }),
    meshDeep: buildPairingDeepLink({ ...base, mesh: true }),
    singleMachine: buildPairingUrl({ ...base, webOrigin: "https://dori.ninehills.tech" }),
  };
}

interface TestServerState {
  readonly dialPayloads: Record<string, unknown>[];
  readonly confirmedSessions: string[];
  readonly denyPayloads: Record<string, unknown>[];
  statusCalls: number;
  statusResult: {
    status: "pending" | "approved" | "denied" | "expired" | "error";
    redirectUrl?: string;
    error?: string;
  };
  needsConfirm: boolean;
  onDial?:
    | ((
        payload: Record<string, unknown>,
        response: { nonce: string; hostId: string; fingerprint: string; code: string },
      ) => void)
    | undefined;
  onStatus?: (() => void) | undefined;
}

function startOAuthTestServer(overrides?: Partial<Pick<TestServerState, "needsConfirm" | "onDial" | "onStatus">>) {
  const mcpIdentity = generateHostIdentity();
  const joinInfo = {
    nonce: "bWNwLWpvaW4tbm9uY2UtMDAx",
    hostId: mcpIdentity.hostId,
    fingerprint: fingerprintOf(mcpIdentity.noise.publicKey),
    code: "482 917",
  };
  const state: TestServerState = {
    dialPayloads: [],
    confirmedSessions: [],
    denyPayloads: [],
    statusCalls: 0,
    statusResult: { status: "pending" },
    needsConfirm: overrides?.needsConfirm ?? true,
    onDial: overrides?.onDial,
    onStatus: overrides?.onStatus,
  };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/oauth/authorize/info") {
        if (url.searchParams.get("code_challenge_method") !== "S256" || !url.searchParams.get("client_id")) {
          return Response.json(
            { ok: false, error: "invalid_request", errorDescription: "Missing or unsupported PKCE parameters." },
            { status: 400 },
          );
        }
        return Response.json({
          ok: true,
          clientId: url.searchParams.get("client_id"),
          clientName: "ChatGPT",
          redirectUri: url.searchParams.get("redirect_uri"),
          suggestedDeviceName: "chatgpt-mcp",
          state: url.searchParams.get("state") ?? "",
          scope: url.searchParams.get("scope") ?? "",
          resource: url.searchParams.get("resource") ?? "",
          pinnedMeshId: null,
        });
      }
      if (url.pathname === "/oauth/authorize/dial" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>;
        state.dialPayloads.push(body);
        const autoConfirm = body["autoConfirm"] === true;
        state.onDial?.(body, joinInfo);
        return Response.json({
          sessionId: "sess_1",
          deviceName: body["deviceName"],
          inviter: "MacBook Pro",
          meshId: "mesh_1",
          ...joinInfo,
          needsConfirm: autoConfirm ? false : state.needsConfirm,
        });
      }
      if (url.pathname === "/oauth/authorize/confirm" && request.method === "POST") {
        const body = (await request.json()) as { sessionId: string };
        state.confirmedSessions.push(body.sessionId);
        return Response.json({ ok: true });
      }
      if (url.pathname === "/oauth/authorize/status") {
        state.statusCalls += 1;
        state.onStatus?.();
        return Response.json(state.statusResult);
      }
      if (url.pathname === "/oauth/authorize/deny" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>;
        state.denyPayloads.push(body);
        const redirectUri = String(body["redirectUri"] ?? "");
        const st = String(body["state"] ?? "");
        const target = new URL(redirectUri);
        target.searchParams.set("error", "access_denied");
        if (st !== "") target.searchParams.set("state", st);
        target.searchParams.set("iss", "https://dori.ninehills.tech");
        return Response.json({ redirectUrl: target.toString() });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, baseUrl: server.url.origin, state, joinInfo };
}

function createHarness(options: UseOAuthAuthorizeOptions) {
  let latest: OAuthAuthorizeController | undefined;
  const waiters = new Set<() => void>();
  function Probe() {
    latest = useOAuthAuthorize(options);
    for (const wake of waiters) wake();
    return null;
  }
  const current = (): OAuthAuthorizeController => {
    if (latest === undefined) throw new Error("controller not mounted");
    return latest;
  };
  const until = (predicate: (c: OAuthAuthorizeController) => boolean): Promise<OAuthAuthorizeController> => {
    if (latest !== undefined && predicate(latest)) return Promise.resolve(latest);
    const { promise, resolve } = Promise.withResolvers<OAuthAuthorizeController>();
    const check = (): void => {
      if (latest !== undefined && predicate(latest)) {
        waiters.delete(check);
        resolve(latest);
      }
    };
    waiters.add(check);
    return promise;
  };
  return { Probe, current, until };
}

describe("Service Worker navigation denylist", () => {
  test("excludes /.well-known, /mcp, and all /oauth routes including /oauth/authorize from SW cache", () => {
    for (const denied of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
      "/.well-known/jwks.json",
      "/.well-known/unknown",
      "/mcp",
      "/mcp/",
      "/mcp?session=1",
      "/oauth",
      "/oauth/register",
      "/oauth/token",
      "/oauth/revoke",
      "/oauth/devices",
      "/oauth/devices/dev-1/revoke",
      "/oauth/authorize",
      `/oauth/authorize${VALID_SEARCH}`,
      "/oauth/authorize/info?client_id=abc",
      "/oauth/authorize/dial",
      "/oauth/authorize/confirm",
      "/oauth/authorize/status?sessionId=1",
      "/oauth/authorize/deny",
    ]) {
      expect(isDeniedNavigation(denied)).toBe(true);
    }

    for (const allowed of ["/", "/settings", "/pair", "/join", "/oauth-other"]) {
      expect(isDeniedNavigation(allowed)).toBe(false);
    }
  });
});

describe("parseOAuthInvite", () => {
  test("accepts mesh invite links and 8-character codes, and rejects single-machine links or install commands", () => {
    const links = sampleLinks();
    const parsedWeb = parseOAuthInvite(links.meshWeb);
    expect(parsedWeb.ok).toBe(true);
    if (parsedWeb.ok) {
      expect(parsedWeb.invite.kind).toBe("link");
      if (parsedWeb.invite.kind === "link") expect(parsedWeb.invite.link.startsWith("doriface://pair#")).toBe(true);
    }

    const parsedCode = parseOAuthInvite("abcd-efgh");
    expect(parsedCode).toEqual({ ok: true, invite: { kind: "code", code: "ABCDEFGH" } });

    const single = parseOAuthInvite(links.singleMachine);
    expect(single.ok).toBe(false);
    if (!single.ok) expect(single.reason).toContain("m=1");

    const install = parseOAuthInvite(`curl -fsSL https://dori.ninehills.tech | DORIFACE_JOIN='${links.meshDeep}' sh`);
    expect(install.ok).toBe(false);
    if (!install.ok) expect(install.reason).toContain("Phone or browser");

    const bad = parseOAuthInvite("not-a-valid-invite");
    expect(bad.ok).toBe(false);
  });
});

describe("OAuthAuthorize dual-track integration against real Bun.serve", () => {
  let root: Root;
  let servers: ReturnType<typeof Bun.serve>[] = [];

  beforeEach(() => {
    Object.assign(globalThis, { window: view, document: view.document });
    root = createRoot(container);
    servers = [];
  });

  afterEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await act(async () => root.unmount());
    for (const server of servers) server.stop(true);
    servers = [];
    for (const key of ["IS_REACT_ACT_ENVIRONMENT", "window", "document"]) Reflect.deleteProperty(globalThis, key);
  });

  test("Track A (unpaired): loads info, dials with mesh invite link, displays 6-digit code, confirms, and redirects on approved", async () => {
    const { server, baseUrl, state } = startOAuthTestServer({ needsConfirm: true });
    servers.push(server);
    const redirected = Promise.withResolvers<string>();
    const expectedRedirect =
      "https://chatgpt.com/connector_platform_oauth_redirect?code=auth_code_1&state=st_abc&iss=https%3A%2F%2Fdori.ninehills.tech";

    const harness = createHarness({
      search: VALID_SEARCH,
      api: createOAuthApi(baseUrl),
      connection: UNCONFIGURED,
      pollIntervalMs: 1,
      onRedirect: redirected.resolve,
    });

    root.render(<harness.Probe />);
    const ready = await harness.until((c) => c.phase.kind === "ready");
    expect(ready.paired).toBe(false);
    expect(ready.deviceName).toBe("chatgpt-mcp");

    const readyHtml = renderToStaticMarkup(<OAuthAuthorizeView controller={ready} />);
    expect(readyHtml).toContain("Authorize ChatGPT");
    expect(readyHtml).toContain(PERMISSION_SUMMARY);
    expect(readyHtml).toContain("Mesh invite link or 8-character code");
    expect(readyHtml).toContain("Connect a device → Phone or browser");
    expect(readyHtml).toContain("doriface-host mesh pair");

    const links = sampleLinks();
    harness.current().setInviteText(links.meshWeb);
    await harness.until((c) => c.inviteText === links.meshWeb);
    await harness.current().submitInvite();

    const confirming = await harness.until((c) => c.phase.kind === "confirming");
    expect(state.dialPayloads).toHaveLength(1);
    expect(state.dialPayloads[0]?.["deviceName"]).toBe("chatgpt-mcp");

    const confirmHtml = renderToStaticMarkup(<OAuthAuthorizeView controller={confirming} />);
    expect(confirmHtml).toContain("482 917");
    expect(confirmHtml).toContain("Code matches");
    expect(confirmHtml).toContain("Approve in Doriterm Desktop");

    await harness.current().confirmCode();
    expect(state.confirmedSessions).toEqual(["sess_1"]);

    state.statusResult = { status: "approved", redirectUrl: expectedRedirect };
    const url = await redirected.promise;
    expect(url).toBe(expectedRedirect);
    await harness.until((c) => c.phase.kind === "redirecting");
  });

  test("Track A (unpaired): shows denied error state and allows retrying with a fresh 8-character code", async () => {
    const { server, baseUrl, state } = startOAuthTestServer({ needsConfirm: false });
    servers.push(server);
    state.statusResult = { status: "denied", error: "Desktop user denied this join request." };

    const harness = createHarness({
      search: VALID_SEARCH,
      api: createOAuthApi(baseUrl),
      connection: UNCONFIGURED,
      pollIntervalMs: 1,
      onRedirect: () => {},
    });

    root.render(<harness.Probe />);
    await harness.until((c) => c.phase.kind === "ready");
    harness.current().setInviteText("ABCD-EFGH");
    await harness.until((c) => c.inviteText === "ABCD-EFGH");
    await harness.current().submitInvite();

    const failed = await harness.until((c) => c.phase.kind === "failed");
    expect(state.dialPayloads[0]?.["invite"]).toEqual({ kind: "code", code: "ABCDEFGH" });
    const failedHtml = renderToStaticMarkup(<OAuthAuthorizeView controller={failed} />);
    expect(failedHtml).toContain("Authorization denied");
    expect(failedHtml).toContain("Desktop user denied this join request.");
    expect(failedHtml).toContain("Try again");

    harness.current().retry();
    const back = await harness.until((c) => c.phase.kind === "ready");
    expect(back.inviteText).toBe("");
  });

  test("Track B (paired): requests mesh offer, dials with autoConfirm, strictly verifies 4-tuple pending join, approves, and redirects", async () => {
    const computer = thisComputer();
    const redirected = Promise.withResolvers<string>();
    const expectedRedirect =
      "https://chatgpt.com/connector_platform_oauth_redirect?code=auth_code_b&state=st_abc&iss=https%3A%2F%2Fdori.ninehills.tech";

    const { server, baseUrl, state, joinInfo } = startOAuthTestServer({
      onDial: (_payload, dial) => {
        const decoy = { ...anotherJoin(), code: dial.code };
        computer.show(decoy, pendingOf(dial));
      },
      onStatus: () => {
        if (computer.approved.includes(joinInfo.nonce)) {
          state.statusResult = { status: "approved", redirectUrl: expectedRedirect };
        }
      },
    });
    servers.push(server);

    const harness = createHarness({
      search: VALID_SEARCH,
      api: createOAuthApi(baseUrl),
      connection: UNCONFIGURED,
      docCalls: computer.calls,
      pollIntervalMs: 1,
      onRedirect: redirected.resolve,
    });

    root.render(<harness.Probe />);
    const ready = await harness.until((c) => c.phase.kind === "ready");
    expect(ready.paired).toBe(true);

    const pairedHtml = renderToStaticMarkup(<OAuthAuthorizeView controller={ready} />);
    expect(pairedHtml).toContain("Authorize ChatGPT");
    expect(pairedHtml).toContain(PERMISSION_SUMMARY);
    expect(pairedHtml).toContain(">Approve<");
    expect(pairedHtml).toContain(">Deny<");
    expect(pairedHtml).not.toContain("Mesh invite link or 8-character code");

    await harness.current().approveConnected();

    expect(state.dialPayloads).toHaveLength(1);
    expect(state.dialPayloads[0]?.["autoConfirm"]).toBe(true);
    expect(computer.written.some((entry) => entry.name === MESH_OFFER_DOC)).toBe(true);
    expect(computer.written.some((entry) => entry.name === MESH_APPROVAL_DOC)).toBe(true);
    expect(computer.approved).toEqual([joinInfo.nonce]);
    expect(await redirected.promise).toBe(expectedRedirect);
  });

  test("Deny flow posts /oauth/authorize/deny and redirects with access_denied", async () => {
    const { server, baseUrl, state } = startOAuthTestServer();
    servers.push(server);
    const redirected = Promise.withResolvers<string>();

    const harness = createHarness({
      search: VALID_SEARCH,
      api: createOAuthApi(baseUrl),
      connection: UNCONFIGURED,
      onRedirect: redirected.resolve,
    });

    root.render(<harness.Probe />);
    await harness.until((c) => c.phase.kind === "ready");
    await harness.current().deny();

    expect(state.denyPayloads).toHaveLength(1);
    expect(await redirected.promise).toBe(
      "https://chatgpt.com/connector_platform_oauth_redirect?error=access_denied&state=st_abc&iss=https%3A%2F%2Fdori.ninehills.tech",
    );
  });

  test("Invalid OAuth parameters show error state and never redirect", async () => {
    const { server, baseUrl } = startOAuthTestServer();
    servers.push(server);
    const redirects: string[] = [];

    const harness = createHarness({
      search: "?response_type=code&client_id=client_chatgpt",
      api: createOAuthApi(baseUrl),
      connection: UNCONFIGURED,
      onRedirect: (url) => void redirects.push(url),
    });

    root.render(<harness.Probe />);
    const invalid = await harness.until((c) => c.phase.kind === "invalid");

    expect(redirects).toEqual([]);
    const html = renderToStaticMarkup(<OAuthAuthorizeView controller={invalid} />);
    expect(html).toContain("Authorization request invalid");
    expect(html).toContain("Missing or unsupported PKCE parameters.");
  });
});
