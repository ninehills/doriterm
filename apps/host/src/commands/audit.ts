import { parseArgs } from "node:util";
import { auditLogPath } from "../audit/audit-log.ts";
import { requestControl } from "../control.ts";
import { defaultStateDir, isRecord } from "../state/files.ts";

export const AUDIT_USAGE = `usage: doriface-host audit status [--json] [--state-dir <dir>]

  Where the log of remote calls on this machine is, and how many records the running host wrote or could not write.`;

/** `doriface-host audit status`: the running host's audit log counts, read over its control socket. */
export async function auditCommand(args: readonly string[], out: (text: string) => void): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args],
    strict: true,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "state-dir": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    out(`${AUDIT_USAGE}\n`);
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== "status") {
    throw new Error(`unknown audit command: ${positionals.join(" ")}`);
  }
  const stateDir = values["state-dir"] ?? defaultStateDir();
  const reply = await requestControl(stateDir, { op: "audit-status" });
  const running = reply !== undefined && reply !== null;
  if (running && (!isRecord(reply) || typeof reply["written"] !== "number" || typeof reply["failed"] !== "number")) {
    throw new Error("bad audit status reply");
  }
  const status = running ? reply : { path: auditLogPath(stateDir) };
  if (values.json) {
    out(`${JSON.stringify({ running, ...status })}\n`);
    return 0;
  }
  out(`audit log: ${String(status["path"])}\n`);
  if (!running) {
    out("the host is not running\n");
    return 0;
  }
  const lastFailure = typeof status["lastFailure"] === "string" ? ` (last: ${status["lastFailure"]})` : "";
  out(`written: ${String(status["written"])}  failed: ${String(status["failed"])}${lastFailure}\n`);
  return 0;
}
