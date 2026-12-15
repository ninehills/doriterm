import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { DEFAULT_FILE, type Exec, readEvents } from "../../../../vendor/loomr/cli/feed.js";
import {
  clearServePid,
  flushNotifyQueue,
  serveAlive,
  writeServePid,
} from "../../../../vendor/loomr/cli/notify-queue.js";
import {
  defaultChat,
  handler,
  NOTIFY_FLUSH_MS,
  NUDGE_EVERY_MS,
  nudgeIdle,
} from "../../../../vendor/loomr/cli/serve.js";
import type { HostOptions } from "../host-types.ts";
import { cliEnv } from "../mcp/hc-cli.ts";
import { openLoomrSocket } from "./socket.ts";

function loomrEnv(options: HostOptions) {
  const env = cliEnv(options);
  const home = env["HOME"] || homedir();
  const paths = options.hc.includes(sep) ? [dirname(options.hc)] : [];
  paths.push(join(home, ".local", "bin"), ...(env["PATH"] ?? "").split(delimiter).filter(Boolean));
  const fallback = home === process.env["HOME"] ? DEFAULT_FILE : join(home, "loomr", ".state", "feed-v2.jsonl");
  return {
    ...env,
    HOME: home,
    PATH: [...new Set(paths)].join(delimiter),
    FEED_FILE: env["FEED_FILE"] || env["LOOMR_FILE"] || fallback,
  };
}

function claimPid(file: string, log: HostOptions["log"]): boolean {
  if (serveAlive(file)) return false;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeServePid(file);
    return true;
  } catch (error) {
    log(`loomr: cannot write serve.pid: ${String(error)}`);
    return false;
  }
}

export async function startLoomr(options: HostOptions) {
  const env = loomrEnv(options);
  const file = env.FEED_FILE;
  const controller = new AbortController();
  const exec: Exec = async (cmd) => {
    controller.signal.throwIfAborted();
    const argv = cmd[0] === "hc" ? [options.hc, ...cmd.slice(1)] : cmd;
    const child = Bun.spawn(argv, {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      signal: controller.signal,
      killSignal: "SIGKILL",
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  };
  const chat = defaultChat(file, env, exec);
  const handle = handler({ env, exec, chat });
  const closeSocket = await openLoomrSocket(options.stateDir, handle);
  const ownsPid = claimPid(file, options.log);
  const timers: ReturnType<typeof setInterval>[] = [];
  const pending = new Set<Promise<unknown>>();
  function repeat(ms: number, task: () => Promise<unknown>) {
    let active = false;
    const run = () => {
      if (active) return;
      active = true;
      const work = task()
        .catch((error: unknown) => options.log(`loomr: ${String(error)}`))
        .finally(() => {
          active = false;
          pending.delete(work);
        });
      pending.add(work);
    };
    timers.push(setInterval(run, ms).unref());
    return run;
  }
  const watch = repeat(3000, () => readEvents(file).then(chat.watch));
  watch();
  if (ownsPid) {
    const nudgedMap = new Map<string, number>();
    repeat(NUDGE_EVERY_MS, () => nudgeIdle({ file, env, exec, chat, nudgedMap }));
    repeat(NOTIFY_FLUSH_MS, () => flushNotifyQueue({ file, env, exec }));
  }
  let stopping: Promise<void> | undefined;
  const stop = async () => {
    for (const timer of timers) clearInterval(timer);
    controller.abort();
    if (ownsPid) clearServePid(file);
    await Promise.all([closeSocket(), ...pending, chat.close()]);
  };
  return { handle, stop: () => (stopping ??= stop()) };
}
