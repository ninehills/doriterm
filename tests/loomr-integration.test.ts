import { HcConnection } from "../packages/client/src/index.ts";
import { WebSocketLink } from "../packages/relay-client/src/index.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { generateToken, SUBPROTOCOL } from "../apps/host/src/auth.ts";
import { type Host, startHost } from "../apps/host/src/host.ts";
import { loomrSocketPath } from "../apps/host/src/loomr/socket.ts";
import { createHcSession, type HcSession } from "../apps/host/src/testing/hc-session.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const HOST_CLI = join(REPO_ROOT, "apps/host/src/cli.ts");
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=",
  "base64",
);

interface RpcReply {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyBase64: string;
}

interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[], env: Record<string, string | undefined>, stdin?: string): ExecResult {
  const proc = Bun.spawnSync([process.execPath, "run", HOST_CLI, ...args], {
    cwd: REPO_ROOT,
    env,
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

async function openLoopbackConnection(url: string, token: string): Promise<HcConnection> {
  const socket = new WebSocket(url, [SUBPROTOCOL, `doriface.token.${token}`]);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", () => resolveOpen(), { once: true });
    socket.addEventListener("error", () => rejectOpen(new Error("WebSocket failed to open")), { once: true });
  });
  return HcConnection.open(new WebSocketLink(socket));
}

async function callLoomrRpc(
  connection: HcConnection,
  req: {
    readonly method: string;
    readonly path: string;
    readonly headers?: Record<string, string>;
    readonly bodyBase64?: string;
  },
): Promise<RpcReply> {
  const input = Buffer.from(JSON.stringify(req), "utf8").toString("base64");
  const result = await connection.call("machine.exec", { argv: ["doriface-host", "loomr-rpc"], input });
  const stderr = Buffer.from(result.stderr, "base64").toString("utf8");
  expect(result.timed_out).toBe(false);
  expect(result.truncated).toBe(false);
  expect(result.code, `loomr-rpc stderr: ${stderr}`).toBe(0);
  const stdout = Buffer.from(result.stdout, "base64").toString("utf8");
  return JSON.parse(stdout) as RpcReply;
}

describe("Loomr host integration over loopback HTTP, Unix RPC, and CLI", () => {
  let rootDir = "";
  let stateDir = "";
  let feedFile = "";
  let session: HcSession | undefined;
  let host: Host | undefined;
  let connection: HcConnection | undefined;
  let env: Record<string, string | undefined> = {};
  const token = generateToken();
  const logs: string[] = [];

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "dori-loomr-integ-"));
    stateDir = join(rootDir, "state");
    const homeDir = join(rootDir, "home");
    const binDir = join(rootDir, "bin");
    feedFile = join(rootDir, "feed-v2.jsonl");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    mkdirSync(binDir, { recursive: true, mode: 0o755 });

    // Route hc machine.exec's `doriface-host` lookup to this branch's CLI and isolated stateDir.
    const wrapperPath = join(binDir, "doriface-host");
    writeFileSync(
      wrapperPath,
      [
        "#!/bin/sh",
        `export DORIFACE_HOST_STATE_DIR=${JSON.stringify(stateDir)}`,
        `export FEED_FILE=${JSON.stringify(feedFile)}`,
        `export HOME=${JSON.stringify(homeDir)}`,
        `exec ${JSON.stringify(process.execPath)} run ${JSON.stringify(HOST_CLI)} "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(wrapperPath, 0o755);

    session = createHcSession("loomr-integ");
    env = {
      ...session.env,
      HOME: homeDir,
      FEED_FILE: feedFile,
      DORIFACE_HOST_STATE_DIR: stateDir,
      LOOM_NO_NOTIFY: "1",
      PATH: `${binDir}${delimiter}${session.env["PATH"] ?? process.env["PATH"] ?? ""}`,
    };

    const seededPost = runCli(
      [
        "loomr",
        "post",
        "--repo",
        "demo-repo",
        "--thread",
        "T-APPROVE",
        "--title",
        "Approve deployment",
        "--body",
        "Awaiting human confirmation",
      ],
      env,
    );
    expect(seededPost.code, seededPost.stderr).toBe(0);

    const seededBlock = runCli(
      [
        "loomr",
        "reply",
        "T-APPROVE",
        "--kind",
        "blocked",
        "--role",
        "worker",
        "--blocked-kind",
        "awaiting_approval",
        "--option",
        "Approve",
        "--option",
        "Reject",
        "--recommend",
        "Approve",
        "Ready to ship?",
      ],
      env,
    );
    expect(seededBlock.code, seededBlock.stderr).toBe(0);

    host = await startHost({
      listen: { hostname: "127.0.0.1", port: 0 },
      directListen: { hostname: "127.0.0.1", port: 0 },
      token,
      hc: session.hc,
      session: session.name,
      stateDir,
      env,
      log: (line) => logs.push(line),
    });

    connection = await openLoopbackConnection(host.url, token);
  }, 60_000);

  afterAll(async () => {
    connection?.close();
    if (host !== undefined) await host.stop();
    if (session !== undefined) await session.dispose();
    if (rootDir !== "") rmSync(rootDir, { recursive: true, force: true });
  });

  test("loopback /v1/loomr enforces bearer auth, loopback/app CORS preflight, and blocks third-party origins", async () => {
    if (host === undefined) throw new Error("host not started");
    const base = `http://127.0.0.1:${host.port}`;

    const missingAuth = await fetch(`${base}/v1/loomr/api/state`);
    expect(missingAuth.status).toBe(401);

    const wrongAuth = await fetch(`${base}/v1/loomr/api/state`, {
      headers: { Authorization: `Bearer ${generateToken()}` },
    });
    expect(wrongAuth.status).toBe(401);

    const allowedOrigins = ["http://127.0.0.1:5173", "http://localhost:5173", "app://-"];
    const preflights = await Promise.all(
      allowedOrigins.map(async (origin) => ({
        origin,
        response: await fetch(`${base}/v1/loomr/api/state`, {
          method: "OPTIONS",
          headers: { Origin: origin },
        }),
      })),
    );
    for (const { origin, response: preflight } of preflights) {
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
      expect(preflight.headers.get("access-control-expose-headers")).toContain("etag");
      expect(preflight.headers.get("access-control-allow-headers")).toContain("If-None-Match");
    }

    const evilPreflight = await fetch(`${base}/v1/loomr/api/state`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("loopback /v1/loomr serves state with ETag/304, orch feed, and lossless PNG upload/pic round-trip", async () => {
    if (host === undefined || connection === undefined) throw new Error("host not started");
    const base = `http://127.0.0.1:${host.port}`;
    const authHeaders = { Authorization: `Bearer ${token}`, Origin: "http://127.0.0.1:5173" };

    const stateRes = await fetch(`${base}/v1/loomr/api/state`, { headers: authHeaders });
    expect(stateRes.status).toBe(200);
    expect(stateRes.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");
    expect(stateRes.headers.get("access-control-expose-headers")).toContain("etag");
    const etag = stateRes.headers.get("etag");
    expect(etag).toBeTruthy();

    const stateBody = (await stateRes.json()) as { threads: Array<{ thread: string; blocked_kind: string | null }> };
    expect(stateBody.threads.some((item) => item.thread === "T-APPROVE")).toBe(true);

    const notModified = await fetch(`${base}/v1/loomr/api/state`, {
      headers: { ...authHeaders, "If-None-Match": etag ?? "" },
    });
    expect(notModified.status).toBe(304);

    const run = await connection.call("terminal.run", { argv: ["/bin/sh", "-c", "sleep 30"] });
    try {
      const feedRes = await fetch(`${base}/v1/loomr/api/orch/feed?terminal=${encodeURIComponent(run.address)}`, {
        headers: authHeaders,
      });
      expect(feedRes.status).toBe(200);
      const feedEtag = feedRes.headers.get("etag");
      expect(feedEtag).toBeTruthy();
      const feedNotMod = await fetch(`${base}/v1/loomr/api/orch/feed?terminal=${encodeURIComponent(run.address)}`, {
        headers: { ...authHeaders, "If-None-Match": feedEtag ?? "" },
      });
      expect(feedNotMod.status).toBe(304);
    } finally {
      await connection.call("terminal.kill", { terminal: run.address }).catch(() => undefined);
      await connection.call("terminal.rm", { terminal: run.address }).catch(() => undefined);
    }

    const uploadRes = await fetch(`${base}/v1/loomr/api/orch/upload`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "image/png" },
      body: SAMPLE_PNG,
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as { ok: boolean; url: string };
    expect(uploaded.ok).toBe(true);
    expect(uploaded.url.startsWith("/api/orch/pic?")).toBe(true);

    const picRes = await fetch(`${base}/v1/loomr${uploaded.url}`, { headers: authHeaders });
    expect(picRes.status).toBe(200);
    expect(picRes.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await picRes.arrayBuffer())).toEqual(SAMPLE_PNG);
  });

  test("LAN/Direct listener never exposes /v1/loomr routes", async () => {
    if (host === undefined || host.e2ee === undefined) throw new Error("direct listener not started");
    const lanUrl = host.e2ee.lanUrls[0];
    expect(lanUrl).toBeTruthy();
    const directUrl = new URL(lanUrl ?? "");
    expect(Number(directUrl.port)).not.toBe(host.port);
    directUrl.protocol = "http:";
    directUrl.pathname = "/v1/loomr/api/state";

    const res = await fetch(directUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });

  test("HcConnection machine.exec loomr-rpc handles state read, Inbox reply write, and PNG binary round-trip", async () => {
    if (connection === undefined) throw new Error("connection not started");

    const stateReply = await callLoomrRpc(connection, { method: "GET", path: "/api/state" });
    expect(stateReply.status).toBe(200);
    expect(stateReply.headers["etag"]).toBeTruthy();
    expect(stateReply.headers["content-type"]).toContain("application/json");
    const initial = JSON.parse(Buffer.from(stateReply.bodyBase64, "base64").toString("utf8")) as {
      threads: Array<{ thread: string; blocked_kind: string | null }>;
    };
    const beforeThread = initial.threads.find((item) => item.thread === "T-APPROVE");
    expect(beforeThread?.blocked_kind).toBe("awaiting_approval");

    const replyBody = JSON.stringify({ thread: "T-APPROVE", text: "Approved via RPC" });
    const writeReply = await callLoomrRpc(connection, {
      method: "POST",
      path: "/api/reply",
      headers: { "content-type": "application/json" },
      bodyBase64: Buffer.from(replyBody, "utf8").toString("base64"),
    });
    expect(writeReply.status).toBe(200);
    const writeJson = JSON.parse(Buffer.from(writeReply.bodyBase64, "base64").toString("utf8")) as { ok: boolean };
    expect(writeJson.ok).toBe(true);

    const afterState = await callLoomrRpc(connection, { method: "GET", path: "/api/state" });
    expect(afterState.status).toBe(200);
    const updated = JSON.parse(Buffer.from(afterState.bodyBase64, "base64").toString("utf8")) as {
      threads: Array<{ thread: string; blocked_kind: string | null }>;
    };
    const afterThread = updated.threads.find((item) => item.thread === "T-APPROVE");
    expect(afterThread?.blocked_kind).toBeNull();

    const uploadReply = await callLoomrRpc(connection, {
      method: "POST",
      path: "/api/orch/upload",
      headers: { "content-type": "image/png" },
      bodyBase64: SAMPLE_PNG.toString("base64"),
    });
    expect(uploadReply.status).toBe(200);
    const uploaded = JSON.parse(Buffer.from(uploadReply.bodyBase64, "base64").toString("utf8")) as {
      ok: boolean;
      url: string;
    };
    expect(uploaded.ok).toBe(true);

    const picReply = await callLoomrRpc(connection, { method: "GET", path: uploaded.url });
    expect(picReply.status).toBe(200);
    expect(picReply.headers["content-type"]).toBe("image/png");
    expect(Buffer.from(picReply.bodyBase64, "base64")).toEqual(SAMPLE_PNG);
  });

  test("loomr-rpc rejects invalid paths, path traversal, invalid JSON, and unreachable sockets", () => {
    const nonApi = runCli(
      ["loomr-rpc", "--state-dir", stateDir],
      env,
      JSON.stringify({ method: "GET", path: "/v1/pair" }),
    );
    expect(nonApi.code).not.toBe(0);
    expect(nonApi.stderr).toContain("/api/");

    const traversal = runCli(
      ["loomr-rpc", "--state-dir", stateDir],
      env,
      JSON.stringify({ method: "GET", path: "/api/../secret" }),
    );
    expect(traversal.code).not.toBe(0);
    expect(traversal.stderr.toLowerCase()).toContain("invalid");

    const badJson = runCli(["loomr-rpc", "--state-dir", stateDir], env, "{not-valid-json");
    expect(badJson.code).not.toBe(0);
    expect(badJson.stderr.length).toBeGreaterThan(0);

    const emptyDir = mkdtempSync(join(tmpdir(), "dori-loomr-missing-"));
    try {
      const unreachable = runCli(
        ["loomr-rpc", "--state-dir", emptyDir],
        env,
        JSON.stringify({ method: "GET", path: "/api/state" }),
      );
      expect(unreachable.code).not.toBe(0);
      expect(unreachable.stderr).toContain("loomr.sock");
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test("doriface-host loomr CLI delegates to vendor/loomr/cli/feed.js against isolated FEED_FILE", () => {
    const cliFeed = join(rootDir, "cli-only-feed.jsonl");
    const cliEnv = { ...env, FEED_FILE: cliFeed };

    const post = runCli(
      ["loomr", "post", "--repo", "cli-repo", "--thread", "T-CLI", "--title", "CLI check", "--body", "hello"],
      cliEnv,
    );
    expect(post.code, post.stderr).toBe(0);

    const list = runCli(["loomr", "ls", "--repo", "cli-repo", "--json"], cliEnv);
    expect(list.code, list.stderr).toBe(0);
    const parsed = JSON.parse(list.stdout) as Array<{ thread: string; title: string }>;
    expect(parsed.some((item) => item.thread === "T-CLI" && item.title === "CLI check")).toBe(true);
  });

  test("host.stop() removes loomr.sock and leaves no listener", async () => {
    const lifeRoot = mkdtempSync(join(tmpdir(), "dori-loomr-life-"));
    const lifeState = join(lifeRoot, "state");
    mkdirSync(lifeState, { recursive: true, mode: 0o700 });
    const lifeSession = createHcSession("loomr-life");
    const lifeEnv = {
      ...lifeSession.env,
      HOME: lifeRoot,
      FEED_FILE: join(lifeRoot, "feed-v2.jsonl"),
      LOOM_NO_NOTIFY: "1",
    };
    const lifeHost = await startHost({
      listen: { hostname: "127.0.0.1", port: 0 },
      token: generateToken(),
      hc: lifeSession.hc,
      session: lifeSession.name,
      stateDir: lifeState,
      env: lifeEnv,
      log: () => undefined,
    });
    const sock = loomrSocketPath(lifeState);
    try {
      expect(existsSync(sock)).toBe(true);
      await lifeHost.stop();
      expect(existsSync(sock)).toBe(false);
    } finally {
      await lifeHost.stop().catch(() => undefined);
      await lifeSession.dispose();
      rmSync(lifeRoot, { recursive: true, force: true });
    }
  });
});
