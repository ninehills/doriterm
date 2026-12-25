import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIT_DIR, AUDIT_FILE, AuditLog, auditLogPath } from "./audit-log.ts";

const POSIX = process.platform !== "win32";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const stateDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "audit-log-"));
  dirs.push(dir);
  return dir;
};
const record = (n: number) => ({ op: "exec", n, pad: "x".repeat(60) });

test.if(POSIX)("the log is 0600 in a 0700 directory, and stays so across rotations", () => {
  const dir = stateDir();
  const log = new AuditLog(dir, { log: () => undefined, maxBytes: 300, generations: 3 });
  for (let n = 0; n < 40; n++) log.append(record(n));
  const audit = join(dir, AUDIT_DIR);
  expect(statSync(audit).mode & 0o777).toBe(0o700);
  const files = readdirSync(audit).toSorted();
  expect(files).toEqual([AUDIT_FILE, `${AUDIT_FILE}.1`, `${AUDIT_FILE}.2`, `${AUDIT_FILE}.3`]);
  for (const file of files) expect(statSync(join(audit, file)).mode & 0o777).toBe(0o600);
  expect(log.status()).toEqual({ path: auditLogPath(dir), written: 40, failed: 0 });
});

test.if(POSIX)("an existing log or directory left open to others is tightened before the next write", () => {
  const dir = stateDir();
  mkdirSync(join(dir, AUDIT_DIR), { mode: 0o755 });
  chmodSync(join(dir, AUDIT_DIR), 0o755);
  writeFileSync(auditLogPath(dir), "", { mode: 0o644 });
  chmodSync(auditLogPath(dir), 0o644);
  new AuditLog(dir, { log: () => undefined }).append(record(1));
  expect(statSync(join(dir, AUDIT_DIR)).mode & 0o777).toBe(0o700);
  expect(statSync(auditLogPath(dir)).mode & 0o777).toBe(0o600);
});

test("rotation keeps at most the configured generations", () => {
  const dir = stateDir();
  const log = new AuditLog(dir, { log: () => undefined, maxBytes: 200, generations: 2 });
  for (let n = 0; n < 50; n++) log.append(record(n));
  expect(readdirSync(join(dir, AUDIT_DIR)).toSorted()).toEqual([AUDIT_FILE, `${AUDIT_FILE}.1`, `${AUDIT_FILE}.2`]);
});

test("a log it cannot write never throws: the loss is counted and logged once", () => {
  const dir = stateDir();
  const lines: string[] = [];
  const log = new AuditLog(dir, { log: (line) => void lines.push(line) });
  log.append(record(0));
  rmSync(auditLogPath(dir));
  mkdirSync(auditLogPath(dir));
  expect(() => {
    log.append(record(1));
    log.append(record(2));
  }).not.toThrow();
  expect(log.status()).toMatchObject({ written: 1, failed: 2 });
  expect(log.status().lastFailure).toMatch(/^E[A-Z]+$/);
  expect(lines).toHaveLength(1);
});
