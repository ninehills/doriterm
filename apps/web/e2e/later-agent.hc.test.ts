import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askAgent } from "./agent-signal.ts";

const AGENT = join(import.meta.dirname, "fake-permission-agent.ts");

let agent: Bun.Subprocess | undefined;
let dir: string | undefined;

afterEach(async () => {
  agent?.kill();
  await agent?.exited;
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  agent = undefined;
  dir = undefined;
});

/** The inotify instances `pid` holds: each is one of the user's few (128 by default), shared with every process. */
const inotifyInstances = (pid: number): number =>
  readdirSync(`/proc/${pid}/fd`).filter((fd) => {
    try {
      return readlinkSync(`/proc/${pid}/fd/${fd}`) === "anon_inode:inotify";
    } catch {
      return false;
    }
  }).length;

/** Starts the agent on a pty, as hc runs it; `seen` resolves once its output holds the text, as the pty delivers it. */
function onPty(log: string): { readonly proc: Bun.Subprocess; readonly seen: (text: string) => Promise<void> } {
  const decoder = new TextDecoder();
  let output = "";
  const waits: { readonly text: string; readonly resolve: () => void }[] = [];
  const proc = Bun.spawn(["bun", AGENT, log, "permission", "later"], {
    terminal: {
      cols: 100,
      rows: 30,
      data(_terminal, chunk) {
        output += decoder.decode(chunk, { stream: true });
        for (const wait of waits.filter(({ text }) => output.includes(text))) {
          waits.splice(waits.indexOf(wait), 1);
          wait.resolve();
        }
      },
    },
  });
  const seen = (text: string): Promise<void> =>
    output.includes(text) ? Promise.resolve() : new Promise((resolve) => waits.push({ text, resolve }));
  return { proc, seen };
}

// A full run's browsers, hosts and agents hold all of the user's inotify instances: an agent that took one to wait for
// its ask then died of EMFILE right after it reported working, so its row never showed and the test timed out waiting
// for it (#2365). Waiting must hold none, whatever else runs.
test.skipIf(process.platform !== "linux")(
  "an agent started later waits for its ask holding no inotify instance, then asks (#2365)",
  async () => {
    dir = mkdtempSync(join(tmpdir(), "df-later-"));
    const log = join(dir, "keys.log");
    const { proc, seen } = onPty(log);
    agent = proc;
    await seen("working…");
    expect(inotifyInstances(proc.pid)).toBe(0);
    askAgent(log);
    await seen("state=blocked:kind=permission:app=claude-code");
  },
);
