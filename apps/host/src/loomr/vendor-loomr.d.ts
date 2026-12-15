declare module "*vendor/loomr/cli/feed.js" {
  export type Env = Readonly<Record<string, string | undefined>>;
  export type Exec = (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  export interface FeedEvent {
    id: string;
    ts: string;
    thread: string;
    repo: string;
    kind: string;
    author: string;
    terminal: string | null;
    body: string | null;
    evidence: Record<string, unknown> | null;
  }
  export const DEFAULT_FILE: string;
  export function readEvents(file: string): Promise<FeedEvent[]>;
  export function main(
    argv: readonly string[],
    deps?: { env?: Env; exec?: Exec; stdin?: () => string | Promise<string>; now?: number },
  ): Promise<number>;
}

declare module "*vendor/loomr/cli/serve.js" {
  import type { Env, Exec, FeedEvent } from "*vendor/loomr/cli/feed.js";

  export interface Chat {
    watch(events: FeedEvent[]): void;
    close(): Promise<void>;
    running(repo: string): boolean;
    ipc(repo: string, text: string): Promise<void>;
    send(repo: string, text: string): Promise<void>;
    reset(repo: string, agent?: string): Promise<void>;
    history(repo: string): Record<string, unknown>;
    subscribe(repo: string, listener: (message: Record<string, unknown>) => void): () => void;
  }
  export const NUDGE_EVERY_MS: number;
  export const NOTIFY_FLUSH_MS: number;
  export function defaultChat(file: string, env: Env, exec: Exec): Chat;
  export function handler(options?: {
    env?: Env;
    exec?: Exec;
    chat?: Chat;
    modfeedTimeoutMs?: number;
  }): (request: Request) => Promise<Response>;
  export function nudgeIdle(options: {
    file: string;
    env?: Env;
    exec?: Exec;
    chat?: Chat | null;
    now?: number;
    minIdleMs?: number;
    nudgedMap?: Map<string, number>;
  }): Promise<number>;
}

declare module "*vendor/loomr/cli/notify-queue.js" {
  import type { Env, Exec } from "*vendor/loomr/cli/feed.js";

  export function serveAlive(file: string): boolean;
  export function writeServePid(file: string): void;
  export function clearServePid(file: string): void;
  export function flushNotifyQueue(options: {
    file: string;
    env?: Env;
    exec?: Exec;
    now?: number;
    maxWaitMs?: number;
  }): Promise<{ sent: number; dropped: number; pending: number }>;
}
