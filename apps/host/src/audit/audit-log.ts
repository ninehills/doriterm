import { appendFileSync, chmodSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensureStateDir } from "../state/files.ts";

export const AUDIT_DIR = "audit";
export const AUDIT_FILE = "remote-calls.log";
export const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_GENERATIONS = 4;

const WINDOWS = process.platform === "win32";

export interface AuditLogStatus {
  readonly path: string;
  readonly written: number;
  readonly failed: number;
  /** The error code of the last failed write (`ENOSPC`, `EACCES`), never its message. */
  readonly lastFailure?: string;
}

/** Where the audit log of `stateDir` lives. */
export const auditLogPath = (stateDir: string): string => join(stateDir, AUDIT_DIR, AUDIT_FILE);

/**
 * The audit log of remote calls (#2509): one JSON line per call in `<state dir>/audit/remote-calls.log`, readable by
 * the owner only (a 0700 directory, a 0600 file), rotated by size to `remote-calls.log.1` .. `.<generations>`. A write
 * that fails never reaches the call it records: it is counted and shown by `doriface-host audit status`.
 */
export class AuditLog {
  readonly #dir: string;
  readonly #file: string;
  readonly #maxBytes: number;
  readonly #generations: number;
  readonly #log: (line: string) => void;
  #ready = false;
  #size = 0;
  #written = 0;
  #failed = 0;
  #lastFailure: string | undefined;

  constructor(
    stateDir: string,
    options: {
      readonly log: (line: string) => void;
      readonly maxBytes?: number | undefined;
      readonly generations?: number | undefined;
    },
  ) {
    this.#dir = join(stateDir, AUDIT_DIR);
    this.#file = join(this.#dir, AUDIT_FILE);
    this.#maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.#generations = Math.max(1, options.generations ?? DEFAULT_GENERATIONS);
    this.#log = options.log;
  }

  append(record: object): void {
    try {
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line);
      if (!this.#ready) this.#open();
      if (this.#size > 0 && this.#size + bytes > this.#maxBytes) this.#rotate();
      appendFileSync(this.#file, line, { mode: 0o600 });
      this.#size += bytes;
      this.#written++;
    } catch (error) {
      this.#ready = false;
      this.#failed++;
      this.#lastFailure = codeOf(error);
      if (this.#failed === 1 || this.#failed % 100 === 0) {
        this.#log(`audit: cannot write ${this.#file} (${this.#lastFailure}); ${this.#failed} records lost so far`);
      }
    }
  }

  status(): AuditLogStatus {
    return {
      path: this.#file,
      written: this.#written,
      failed: this.#failed,
      ...(this.#lastFailure === undefined ? {} : { lastFailure: this.#lastFailure }),
    };
  }

  /** Makes the directory owner-only and tightens a file left wider than 0600 by anything else. */
  #open(): void {
    ensureStateDir(this.#dir);
    const stat = statSync(this.#file, { throwIfNoEntry: false });
    if (stat !== undefined && !WINDOWS && (stat.mode & 0o777) !== 0o600) chmodSync(this.#file, 0o600);
    this.#size = stat?.size ?? 0;
    this.#ready = true;
  }

  /** `remote-calls.log` becomes `.1`, each `.n` becomes `.n+1`, and the oldest past the kept generations goes. */
  #rotate(): void {
    rmSync(`${this.#file}.${this.#generations}`, { force: true });
    for (let n = this.#generations - 1; n >= 1; n--) {
      if (statSync(`${this.#file}.${n}`, { throwIfNoEntry: false }) !== undefined) {
        renameSync(`${this.#file}.${n}`, `${this.#file}.${n + 1}`);
      }
    }
    renameSync(this.#file, `${this.#file}.1`);
    this.#size = 0;
  }
}

function codeOf(error: unknown): string {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : "error";
}
