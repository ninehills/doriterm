import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateToken } from "./auth.ts";
import { createHcSession } from "./testing/hc-session.ts";
import { openWsClient } from "./testing/ws-client.ts";

const CLI = join(import.meta.dir, "cli.ts");
/** These tests spawn the CLI; a cold transpiler cache alone can take most of bun's 5 s default. */
setDefaultTimeout(30_000);

/** A process's command line as another local user sees it in the process list. */
type ReadArgs = (pid: number) => Promise<string>;

const psArgs: ReadArgs = async (pid) => {
  const ps = Bun.spawn(["ps", "-o", "args=", "-p", String(pid)], { stdout: "pipe" });
  const text = await new Response(ps.stdout).text();
  await ps.exited;
  return text;
};

interface Listening {
  readonly url: string;
  /** Settles once the host closed its stderr: the pipe is read to its end, so no later log line meets a closed pipe. */
  readonly drained: Promise<void>;
}

/** Reads the host's stderr until its start-up line, and keeps reading the rest of it until the host closes it. */
async function listening(stderr: ReadableStream<Uint8Array>): Promise<Listening> {
  const reader = stderr.getReader();
  const drain = async (): Promise<void> => {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- reads the host's log to its end
      const next = await reader.read();
      if (next.done) return;
    }
  };
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- the start-up line arrives in chunks
    const next = await reader.read();
    if (next.done) throw new Error(`the host exited before it listened: ${text}`);
    text += decoder.decode(next.value, { stream: true });
    const url = /listening on (ws:\/\/\S+)/.exec(text)?.[1];
    if (url !== undefined) return { url, drained: drain() };
  }
}

interface Started {
  readonly args: string;
  readonly opened: boolean;
}

/** Starts the host CLI with `flags` and `env` on a scratch core, reads its command line, then opens a pipe with `token`. */
async function startAndProbe(
  token: string,
  flags: readonly string[],
  extraEnv: Readonly<Record<string, string | undefined>>,
  readArgs: ReadArgs = psArgs,
): Promise<Started> {
  const session = createHcSession("dh-argv");
  const stateDir = mkdtempSync(join(tmpdir(), "dh-argv-"));
  const proc = Bun.spawn(
    [
      process.execPath,
      CLI,
      "--listen",
      "127.0.0.1:0",
      "--no-relay",
      "--hc",
      session.hc,
      "--session",
      session.name,
      "--state-dir",
      stateDir,
      ...flags,
    ],
    {
      env: { ...session.env, HOME: stateDir, DORITERM_DISABLE_TELEMETRY: "1", ...extraEnv },
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const started = listening(proc.stderr);
  try {
    const { url } = await started;
    const args = await readArgs(proc.pid);
    const opened = await openWsClient(url, token).then(
      (client) => {
        client.socket.close();
        return true;
      },
      () => false,
    );
    return { args, opened };
  } finally {
    proc.kill("SIGTERM");
    await proc.exited;
    await started.then(
      (log) => log.drained,
      () => undefined,
    );
    await session.dispose();
    rmSync(stateDir, { recursive: true, force: true });
  }
}

/** Runs the host CLI where it must refuse to start, and resolves with its exit code and everything it logged. */
async function refusedStart(flags: readonly string[], extraEnv: Readonly<Record<string, string>>) {
  const stateDir = mkdtempSync(join(tmpdir(), "dh-argv-"));
  try {
    const proc = Bun.spawn(
      [
        process.execPath,
        CLI,
        "--listen",
        "127.0.0.1:0",
        "--no-relay",
        "--hc",
        "/nonexistent/hc",
        "--state-dir",
        stateDir,
        ...flags,
      ],
      {
        env: { ...process.env, HOME: stateDir, DORITERM_DISABLE_TELEMETRY: "1", ...extraEnv },
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    return { code, stderr };
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "win32")("a host given no usable token", () => {
  test("with no token at all, or an empty one, it makes its own: a pipe with any other token is refused", async () => {
    // An empty token is presented too: a host that kept the empty one would let it through.
    for (const [given, presented] of [
      [undefined, generateToken()],
      ["", ""],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one host at a time
      const started = await startAndProbe(presented, [], { DORIFACE_HOST_TOKEN: given });
      expect(started.opened).toBe(false);
    }
  });

  test("a token that is not one stops the host before it listens, from the environment or --token", async () => {
    for (const [flags, env] of [
      [[], { DORIFACE_HOST_TOKEN: "short" }],
      [["--token=short"], {}],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one host at a time
      const refused = await refusedStart(flags, env);
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain("the token must be");
      expect(refused.stderr).not.toContain("listening on");
    }
  });
});

describe.skipIf(process.platform === "win32")("the owner token and the process list", () => {
  test("a host given its token through DORIFACE_HOST_TOKEN shows no token in its command line, and the pipe opens", async () => {
    const token = generateToken();
    const started = await startAndProbe(token, [], { DORIFACE_HOST_TOKEN: token });
    expect(started.args).toContain(CLI);
    expect(started.args).not.toContain(token);
    expect(started.opened).toBe(true);
  });

  test("--token still works, and its value is in the command line other local users can read", async () => {
    const token = generateToken();
    // The `=` form: a random token can start with "-", which the separate-argument form would read as an option.
    const started = await startAndProbe(token, [`--token=${token}`], {});
    expect(started.args).toContain(token);
    expect(started.opened).toBe(true);
  });
});
