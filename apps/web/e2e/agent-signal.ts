import { readFileSync, writeFileSync } from "node:fs";

/**
 * How a fake agent started `later` (fake-permission-agent.ts) is told to ask: a signal to the pid it records beside its
 * key log, not a file it watches. A watch holds one of the user's inotify instances (128 by default) for the agent's
 * whole life; a full run's browsers, hosts and agents use them all, the watch then throws EMFILE and the agent exits
 * right after it reports working, so its row never shows in the Agents list (#2365). A signal holds nothing.
 */
const pidFile = (log: string): string => `${log}.pid`;

export const ASK_SIGNAL = "SIGUSR2";

/** The agent's side: records its pid; call it after the handler is installed and before it reports working. */
export const recordAgentPid = (log: string): void => writeFileSync(pidFile(log), String(process.pid));

/** The test's side: makes the agent ask now. */
export const askAgent = (log: string): void =>
  void process.kill(Number(readFileSync(pidFile(log), "utf8")), ASK_SIGNAL);
