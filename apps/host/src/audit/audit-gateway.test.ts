import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeCore, rpcFrame } from "../testing/audit-harness.ts";
import { dial, gatewayOn, peerHello } from "../testing/gateway-harness.ts";
import { machine } from "../testing/mesh-history.ts";
import { AUDIT_DIR, AuditLog, auditLogPath } from "./audit-log.ts";
import type { AuditRecord } from "./audit-tap.ts";

const b64 = (text: string): string => Buffer.from(text).toString("base64");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Every secret a call or its answer carries; none may reach the audit log, in clear or as the base64 it travels in. */
const CANARIES = [
  "canary-argv-bearer-7f3a",
  "canary-env-9c1d",
  "canary-stdin-2b8e",
  "canary-stdout-5e0f",
  "canary-stderr-1a2b",
  "canary-line-4d6c",
  "canary-file-text-8a9b",
  "canary-file-data-3c4d",
  "canary-edit-6e7f",
  "canary-send-0a1b",
] as const;
const [ARGV, ENV, STDIN, STDOUT, STDERR, LINE, TEXT, DATA, EDIT, SEND] = CANARIES;

const request = rpcFrame;

/** The canned answer the fake core gives each method; an edit fails, with a canary in its message. */
function answer(method: string): object {
  if (method === "machine.exec")
    return { code: 3, ms: 5, stdout: b64(STDOUT), stderr: b64(STDERR), timed_out: false, truncated: false };
  if (method === "file.read") return { first: 1, last: 1, lines: 1, text: TEXT };
  if (method === "file.edit") return { error: `no ${EDIT}` };
  return { bytes: 10, path: "/home/someone/notes.txt" };
}

test("a member's exec, file read, write and edit each leave one record with no payload, env, input or output (#2509)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-gateway-"));
  dirs.push(dir);
  const [founder, member] = [machine("founder"), machine("member")];
  const log = new AuditLog(dir, { log: () => undefined });
  const written = Promise.withResolvers<void>();
  const records: AuditRecord[] = [];
  const audit = {
    append(record: AuditRecord) {
      log.append(record);
      records.push(record);
      if (records.length === 6) written.resolve();
    },
  };
  const setup = gatewayOn(founder, member, { dir, openPipe: () => fakeCore(answer), audit });
  const run = await dial(setup, member.identity.noise, founder);
  run.send(peerHello(member.hcId));
  run.client.send(
    request(2, "machine.exec", {
      argv: ["curl", "-H", `Authorization: Bearer ${ARGV}`, "https://example.invalid"],
      env: { API_TOKEN: ENV },
      input: b64(STDIN),
      cwd: "/srv/app",
    }),
  );
  run.client.send(request(3, "machine.exec", { line: `export TOKEN=${LINE} && deploy --now`, timeout: 30 }));
  run.client.send(request(4, "file.read", { path: "/home/someone/notes.txt" }));
  run.client.send(request(5, "file.write", { path: "notes.txt", cwd: "/home/someone", data: b64(DATA) }));
  run.client.send(request(6, "file.edit", { path: "notes.txt", edits: [{ old: EDIT, new: EDIT }] }));
  run.client.send(request(7, "terminal.send", { terminal: "t3", text: SEND }));
  await written.promise;

  const text = readFileSync(auditLogPath(dir), "utf8");
  for (const canary of CANARIES) {
    expect(text).not.toContain(canary);
    expect(text).not.toContain(b64(canary));
  }
  const lines = text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(lines).toHaveLength(6);
  const caller = { kind: "member", id: member.identity.hostId, name: "member" };
  expect(lines[0]).toMatchObject({
    caller,
    via: "lan",
    op: "exec",
    argv: ["curl", "-H", "<redacted>"],
    argc: 4,
    cwd: "/srv/app",
    result: "ok",
    exit: 3,
  });
  expect(lines[1]).toMatchObject({
    op: "exec",
    shell: true,
    argv: ["export", "TOKEN=<redacted>", "&&"],
    argc: 5,
    exit: 3,
  });
  expect(lines[2]).toMatchObject({ op: "file-read", path: "/home/someone/notes.txt", result: "ok" });
  expect(lines[3]).toMatchObject({ op: "file-write", path: "notes.txt", cwd: "/home/someone", result: "ok" });
  expect(lines[4]).toMatchObject({ op: "file-edit", path: "notes.txt", result: "error", error: -32001 });
  expect(lines[5]).toMatchObject({ op: "input", terminal: "t3", result: "ok" });
  for (const line of lines) {
    expect(
      Object.keys(line).filter((key) =>
        ["env", "input", "data", "edits", "text", "stdout", "stderr", "line"].includes(key),
      ),
    ).toEqual([]);
    expect(typeof line.ms).toBe("number");
    expect(Number.isNaN(Date.parse(line.at))).toBe(false);
  }
  if (process.platform !== "win32") {
    expect(statSync(auditLogPath(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, AUDIT_DIR)).mode & 0o777).toBe(0o700);
  }
  expect(log.status()).toMatchObject({ written: 6, failed: 0 });
  run.client.close();
});
