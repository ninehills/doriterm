import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateToken, SUBPROTOCOL } from "./auth.ts";
import { type Host, startHost } from "./host.ts";
import { createHcSession, type HcSession } from "./testing/hc-session.ts";

setDefaultTimeout(30_000);

const LAN_HOSTNAME = "127.0.0.2";
const FOREIGN_HOST = "other-name.example";

/** Whether this machine can bind a second loopback address (Linux can; macOS needs an alias first). */
function canBind(hostname: string): boolean {
  try {
    void Bun.serve({ hostname, port: 0, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
}

/** Sends one raw HTTP request, so Host and Origin are exactly as given, and resolves with the response head. */
function rawHead(hostname: string, port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let head = "";
    const socket = connect(port, hostname, () => socket.write(request));
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      head += chunk;
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.destroy();
      resolve(head.slice(0, end));
    });
    socket.on("error", reject);
    socket.on("close", () => reject(new Error(`closed before a response head: ${JSON.stringify(head)}`)));
  });
}

const statusOf = (head: string): number => Number(head.split(" ")[1]);

const get = (path: string, host: string): string =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;

const upgrade = (path: string, host: string, extra: readonly string[]): string =>
  [
    `GET ${path} HTTP/1.1`,
    `Host: ${host}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Version: 13",
    `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64")}`,
    ...extra,
    "",
    "",
  ].join("\r\n");

let session: HcSession;
let host: Host;
let stateDir: string;
const lanBindable = canBind(LAN_HOSTNAME);

beforeAll(async () => {
  session = createHcSession("dh-listener-guard");
  stateDir = mkdtempSync(join(tmpdir(), "dh-listener-guard-"));
  host = await startHost({
    listen: { hostname: "127.0.0.1", port: 0 },
    lanListen: lanBindable ? { hostname: LAN_HOSTNAME, port: 0 } : undefined,
    token: generateToken(),
    hc: session.hc,
    session: session.name,
    env: session.env,
    stateDir,
    log: () => {},
  });
});

afterAll(async () => {
  await host.stop();
  await session.dispose();
  rmSync(stateDir, { recursive: true, force: true });
});

/** The listeners under test: the loopback one, and the LAN one where a second loopback address can be bound. */
const listeners: readonly { readonly name: string; readonly skip: boolean; readonly at: () => [string, number] }[] = [
  { name: "the loopback listener", skip: false, at: () => ["127.0.0.1", host.port] },
  {
    name: "the LAN listener",
    skip: !lanBindable,
    at: () => {
      const url = new URL(host.e2ee?.lanUrls[0] ?? "ws://127.0.0.2:0/");
      return [url.hostname, Number(url.port)];
    },
  },
];

for (const listener of listeners) {
  describe.skipIf(listener.skip)(listener.name, () => {
    test("token-free reads answer a Host that names this machine, and refuse a Host that names another one", async () => {
      const [hostname, port] = listener.at();
      const own = await rawHead(hostname, port, get("/healthz", `${hostname}:${port}`));
      expect(statusOf(own)).toBe(200);
      expect(statusOf(await rawHead(hostname, port, get("/healthz", `localhost:${port}`)))).toBe(200);
      expect(statusOf(await rawHead(hostname, port, get("/healthz", FOREIGN_HOST)))).toBe(403);
      const suite = statusOf(await rawHead(hostname, port, get("/v1/suite", `${hostname}:${port}`)));
      expect([200, 404]).toContain(suite);
      expect(statusOf(await rawHead(hostname, port, get("/v1/suite", FOREIGN_HOST)))).toBe(403);
    });

    test("an end-to-end upgrade opens with no Origin or a Doriterm origin, and is refused from any other page", async () => {
      const [hostname, port] = listener.at();
      const hostHeader = `${hostname}:${port}`;
      for (const origin of [undefined, "app://doriface", "http://127.0.0.1:5173", "https://dori.ninehills.tech"]) {
        const extra = origin === undefined ? [] : [`Origin: ${origin}`];
        // oxlint-disable-next-line no-await-in-loop -- one upgrade at a time keeps each answer tied to its origin
        expect(statusOf(await rawHead(hostname, port, upgrade("/v1/e2ee", hostHeader, extra)))).toBe(101);
      }
      const foreign = await rawHead(
        hostname,
        port,
        upgrade("/v1/e2ee", hostHeader, ["Origin: https://other-site.example"]),
      );
      expect(statusOf(foreign)).toBe(403);
    });
  });
}

// No Host at all, or one with userinfo, a path or a query, never reaches these routes (the URL built from it names
// another path); request-guard.test.ts covers hostAllowed refusing those forms itself.
describe("a Host or Origin that cannot be read is refused, not let through", () => {
  test.each(["[::1", "256.1.1.1", "[::1]:x"])("a token-free read with Host %p", async (header) => {
    expect(statusOf(await rawHead("127.0.0.1", host.port, get("/healthz", header)))).toBe(403);
  });

  test.each(["null", "not a url", "app://doriface.other", "https://"])(
    "an end-to-end upgrade with Origin %p",
    async (origin) => {
      const head = await rawHead(
        "127.0.0.1",
        host.port,
        upgrade("/v1/e2ee", `127.0.0.1:${host.port}`, [`Origin: ${origin}`]),
      );
      expect(statusOf(head)).toBe(403);
    },
  );
});

test("the token-gated pipe still refuses another page's upgrade by its token, as before", async () => {
  const head = await rawHead(
    "127.0.0.1",
    host.port,
    upgrade("/v1/hc", FOREIGN_HOST, [
      "Origin: https://other-site.example",
      `Sec-WebSocket-Protocol: ${SUBPROTOCOL}, doriface.token.${"A".repeat(43)}`,
    ]),
  );
  expect(statusOf(head)).toBe(401);
});
