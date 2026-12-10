import {
  HcRpcError,
  STAT_FN,
  statLine,
  type Edit,
  type IdleOrWorking,
  type JsonObject,
  type MachineExecParams,
  type MachineView,
} from "@doriface/protocol";
import { HOST_ID_PATTERN } from "@doriface/relay-client";
import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, normalize, posix, resolve } from "node:path";
import type { McpGatewayConfig } from "./config.ts";
import type { ActiveDeviceContext, HcPool } from "./hc-pool.ts";
import { isRecord } from "./http.ts";
import type { McpStore } from "./store.ts";

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
  readonly annotations: McpToolAnnotations;
}

export interface ToolCallExecution {
  readonly text: string;
  readonly isError: boolean;
}

const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const DESTRUCTIVE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

const DESTRUCTIVE_LOCAL: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const LIST_LIMIT = 1000;
const MATCH_LIMIT = 200;
const OUTPUT_BUDGET = 32 * 1024;
const MAX_EXEC_TIMEOUT_SEC = 600;
const DEFAULT_EXEC_TIMEOUT_SEC = 60;
const DEFAULT_WAIT_TIMEOUT_SEC = 180;
const TEMPLATE_LAUNCH_TIMEOUT_MS = 70_000;
const TEMPLATE_READY_BUFFER_SEC = 65;

const FILE_SCRIPTS = {
  stat: `${STAT_FN}; [ -e "$1" ] || [ -L "$1" ] || exit 3; st "$1"`,
  list: `${STAT_FN}; [ -d "$1" ] || exit 4; n=0; for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; n=$((n+1)); [ $n -gt ${LIST_LIMIT} ] && { printf 'more\\0'; break; }; printf '%s\t%s\\0' "$(st "$f")" "\${f##*/}"; done | head -c ${OUTPUT_BUDGET}`,
  glob: `[ -d "$1" ] || exit 4; find "$1" \\( -name .git -o -name node_modules -o -name doriface-host -o -name 'doriface-host-*' \\) -prune -o -type f -name "$2" -print | head -n ${LIST_LIMIT + 1} | head -c ${OUTPUT_BUDGET}`,
  grep: `[ -e "$1" ] || exit 3; { grep -rnIH --null $3 --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=doriface-host --exclude-dir='doriface-host-*' -E -e "$2" -- "$1"; echo "grep-exit $?" >&2; } | head -n ${MATCH_LIMIT + 1} | head -c ${OUTPUT_BUDGET}`,
} as const;

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "list_machines",
    description: "List machines in the Doriterm mesh cluster and any SSH machines connected to them.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_templates",
    description:
      "List available agent role templates (~/.config/herdr-core/templates) on a specific machine or across online cluster machines. Check before launching an agent with run_terminal.",
    inputSchema: {
      type: "object",
      properties: {
        machine: { type: "string", description: "Optional machine name or hostId." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_terminals",
    description:
      "List live (or all) terminals across the cluster or on a specific machine. Includes the user's other active work; only touch terminals you started or the user specified.",
    inputSchema: {
      type: "object",
      properties: {
        machine: { type: "string", description: "Optional machine name or hostId." },
        all: { type: "boolean", description: "Include finished terminals." },
        labels: { type: "object", additionalProperties: { type: "string" } },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "get_terminal",
    description:
      "Inspect one terminal's observed state, OSC 7501 status, template, foreground process/cwd, and first_message delivery outcome.",
    inputSchema: {
      type: "object",
      properties: {
        terminal: { type: "string", description: "Terminal address, name, or machine/address." },
        machine: { type: "string", description: "Optional machine name or hostId." },
      },
      required: ["terminal"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "read_terminal",
    description:
      "Read the visible screen (lines: 0) plus recent scrollback history from a terminal. While status is working, blocked, or error, history reads return only the visible screen without scrolling.",
    inputSchema: {
      type: "object",
      properties: {
        terminal: { type: "string", description: "Terminal address, name, or machine/address." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        lines: { type: "integer", minimum: 0, description: "History lines above the screen." },
      },
      required: ["terminal"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "run_terminal",
    description:
      "Start a persistent terminal on a cluster machine. For agents, prefer list_templates + argv: [templateOrAgent, task] interactively (never one-shot -p print mode; Codex must pass --no-daemon; always check first_message.sent). Omit both argv and command to start the machine's default shell.",
    inputSchema: {
      type: "object",
      properties: {
        argv: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description:
            "Program and arguments, or [templateName, task] to launch an interactive agent/template. Mutually exclusive with command.",
        },
        command: {
          type: "string",
          description: "Shell command line to run (mutually exclusive with argv).",
        },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Working directory." },
        name: { type: "string", description: "Optional unique terminal name." },
        labels: { type: "object", additionalProperties: { type: "string" } },
        outliveParent: { type: "boolean", description: "Keep running after parent exits (default true)." },
        wait: {
          type: "boolean",
          description: "Wait until the program stops working or exits and return its output.",
        },
        timeoutSeconds: {
          type: "integer",
          minimum: 1,
          maximum: MAX_EXEC_TIMEOUT_SEC,
          description: "Wait timeout in seconds when wait is true.",
        },
        rm: { type: "boolean", description: "Remove the terminal right after it exits." },
        keep: { type: "boolean", description: "Replace a lost program with a recovery shell in place." },
      },
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
  },
  {
    name: "exec_command",
    description: "Run a non-interactive command on a cluster machine and return its exit code, stdout, and stderr.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command line to execute." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Working directory." },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: MAX_EXEC_TIMEOUT_SEC },
      },
      required: ["command"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
  },
  {
    name: "send_terminal",
    description:
      "Send text (with optional wait: true to await turn completion and if: 'idle'|'working'), named keys (e.g. trust/menu dialogs), or interrupt: true to a live terminal. On blocked status, call read_terminal and ask the user first—never use force: true to bypass a permission decision.",
    inputSchema: {
      type: "object",
      properties: {
        terminal: { type: "string", description: "Terminal address, name, or machine/address." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        text: { type: "string", description: "Text pasted and submitted with Enter." },
        keys: { type: "array", items: { type: "string" }, description: "Named keys such as enter, esc, ctrl+c." },
        interrupt: { type: "boolean", description: "Send the stop key (esc or ctrl+c)." },
        wait: { type: "boolean", description: "With text: wait until the turn started by this send finishes." },
        timeoutSeconds: {
          type: "integer",
          minimum: 1,
          maximum: MAX_EXEC_TIMEOUT_SEC,
          description: "With text and wait: true, seconds before check-in.",
        },
        force: {
          type: "boolean",
          description: "With text: send even if blocked (only after asking the user; never bypass permission prompts).",
        },
        if: {
          type: "string",
          enum: ["idle", "working"],
          description: "With text: only send if the terminal status matches this state.",
        },
      },
      required: ["terminal"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_LOCAL,
  },
  {
    name: "wait_terminal",
    description:
      "Wait until a terminal stops working, blocks, exits, matches output, or reaches timeoutSeconds. Never use sleep/polling loops; for plain programs (builds, servers), pass output to match readiness text printed after wait starts.",
    inputSchema: {
      type: "object",
      properties: {
        terminal: { type: "string", description: "Terminal address, name, or machine/address." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        output: {
          type: "string",
          description: "For plain programs: return when output printed after wait starts contains this text.",
        },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: MAX_EXEC_TIMEOUT_SEC },
      },
      required: ["terminal"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "manage_terminal",
    description:
      "Kill, remove, label, or toggle keep-alive recovery on a terminal. Clean up terminals you started with kill then rm once work is accepted; do not disturb the user's other terminals.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["kill", "rm", "label", "keep"] },
        terminal: { type: "string", description: "Terminal address, name, or machine/address." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        labels: { type: "object", additionalProperties: { type: "string" } },
        keep: { type: "boolean", description: "For action='keep' (default true)." },
      },
      required: ["action", "terminal"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_LOCAL,
  },
  {
    name: "read_file",
    description: "Read a text file from a cluster machine (refuses doriface-host private state directories).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Base directory for relative paths." },
        offset: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1 },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "write_file",
    description: "Write a text file atomically on a cluster machine (refuses doriface-host private state directories).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path." },
        content: { type: "string", description: "UTF-8 file content." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Base directory for relative paths." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "edit_file",
    description:
      "Apply exact-match text edits to a file on a cluster machine (refuses doriface-host state directories).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path." },
        edits: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              old: { type: "string" },
              new: { type: "string" },
            },
            required: ["old", "new"],
            additionalProperties: false,
          },
        },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Base directory for relative paths." },
      },
      required: ["path", "edits"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_LOCAL,
  },
  {
    name: "search_files",
    description: "Inspect or search files on a cluster machine with action list, stat, glob, or grep.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "stat", "glob", "grep"] },
        path: { type: "string", description: "File or directory path." },
        pattern: { type: "string", description: "Pattern for glob (filename) or grep (extended regex)." },
        ignoreCase: { type: "boolean", description: "Case-insensitive grep." },
        machine: { type: "string", description: "Optional machine name or hostId." },
        cwd: { type: "string", description: "Base directory for relative paths." },
      },
      required: ["action", "path"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

class ToolRefusedError extends Error {
  override readonly name = "ToolRefusedError";
}

const STATE_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.local\/state\/doriface-host(-[^/]*)?(\/|$)/iu,
  /(^|\/)application support\/doriface-host(-[^/]*)?(\/|$)/iu,
  /(^|\/)\.config\/doriface-host(-[^/]*)?(\/|$)/iu,
  /(^|\/)appdata\/(roaming|local)\/doriface-host(-[^/]*)?(\/|$)/iu,
  /(^|\/)doriface-host(-[^/]*)?\/(identity|mesh|devices|pairing|keys?)(\.json)?(\/|$)/iu,
  /(^|\/)doriface-host(-[^/]*)?$/iu,
];

const foldPath = (value: string): string =>
  posix.normalize(value.replaceAll("\\", "/").normalize("NFKC").toLowerCase());

export function touchesState(targetPath: string, cwd?: string, extraStateDirs: readonly string[] = []): boolean {
  const candidates: string[] = [targetPath];
  if (cwd !== undefined && cwd !== "") {
    candidates.push(cwd);
    if (!isAbsolute(targetPath) && !targetPath.startsWith("~/") && targetPath !== "~") {
      candidates.push(posix.join(cwd, targetPath));
    }
  }
  const home = homedir();
  const stateDirs = [
    `${home}/.local/state/doriface-host`,
    `${home}/Library/Application Support/doriface-host`,
    ...extraStateDirs,
  ].map((dir) => foldPath(normalize(dir)));

  const checkOne = (raw: string): boolean => {
    const expanded = raw === "~" || raw.startsWith("~/") ? `${home}${raw.slice(1)}` : raw;
    const folded = foldPath(expanded);
    if (STATE_PATH_PATTERNS.some((pattern) => pattern.test(folded))) return true;
    const resolved = foldPath(normalize(isAbsolute(expanded) ? expanded : resolve(cwd ?? "/", expanded)));
    if (STATE_PATH_PATTERNS.some((pattern) => pattern.test(resolved))) return true;
    if (stateDirs.some((dir) => resolved === dir || resolved.startsWith(`${dir}/`))) return true;
    try {
      const real = foldPath(realpathSync.native(expanded));
      if (STATE_PATH_PATTERNS.some((pattern) => pattern.test(real))) return true;
      if (stateDirs.some((dir) => real === dir || real.startsWith(`${dir}/`))) return true;
    } catch {
      try {
        const linked = readlinkSync(expanded);
        const resolvedLink = foldPath(isAbsolute(linked) ? linked : resolve(expanded, "..", linked));
        if (STATE_PATH_PATTERNS.some((pattern) => pattern.test(resolvedLink))) return true;
        if (stateDirs.some((dir) => resolvedLink === dir || resolvedLink.startsWith(`${dir}/`))) return true;
      } catch {
        // Path does not exist locally or lives on a remote host.
      }
    }
    return false;
  };

  return candidates.some(checkOne);
}

const MESH_LINE_PATTERN = / connect --mesh\b.*?\s(\S+)$/;

/** The mesh member hostId a machine.list entry dials via `connect --mesh`, or undefined for non-mesh machines. */
export function meshLineHostId(machine: Pick<MachineView, "via" | "target">): string | undefined {
  if (machine.via !== true) return undefined;
  const dialed = MESH_LINE_PATTERN.exec(machine.target)?.[1];
  return dialed !== undefined && HOST_ID_PATTERN.test(dialed) ? dialed : undefined;
}

function reqString(args: Readonly<Record<string, unknown>>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val === "") throw new ToolRefusedError(`${key} must be a non-empty string`);
  return val;
}

function optString(args: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (typeof val !== "string") throw new ToolRefusedError(`${key} must be a string`);
  return val === "" ? undefined : val;
}

function optInt(args: Readonly<Record<string, unknown>>, key: string, min: number, max: number): number | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) {
    throw new ToolRefusedError(`${key} must be an integer between ${min} and ${max}`);
  }
  return val;
}

function optBool(args: Readonly<Record<string, unknown>>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") throw new ToolRefusedError(`${key} must be a boolean`);
  return val;
}

function optStringArray(args: Readonly<Record<string, unknown>>, key: string): readonly string[] | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.length === 0 || !val.every((item): item is string => typeof item === "string")) {
    throw new ToolRefusedError(`${key} must be a non-empty array of strings`);
  }
  if (val[0] === "") throw new ToolRefusedError(`${key}[0] must be a non-empty string`);
  return val;
}

function optIdleOrWorking(args: Readonly<Record<string, unknown>>, key: string): IdleOrWorking | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (val !== "idle" && val !== "working") throw new ToolRefusedError(`${key} must be 'idle' or 'working'`);
  return val;
}

function optStringMap(args: Readonly<Record<string, unknown>>, key: string): Record<string, string> | undefined {
  const val = args[key];
  if (val === undefined) return undefined;
  if (!isRecord(val)) throw new ToolRefusedError(`${key} must be an object of strings`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v !== "string") throw new ToolRefusedError(`${key}.${k} must be a string`);
    out[k] = v;
  }
  return out;
}

function resolveTerminalTarget(
  ctx: ActiveDeviceContext,
  terminal: string,
  explicitMachine: string | undefined,
): { readonly terminal: string; readonly machine: string | undefined } {
  if (explicitMachine !== undefined) return { terminal, machine: explicitMachine };
  const slash = terminal.indexOf("/");
  if (slash <= 0) return { terminal, machine: undefined };
  const prefix = terminal.slice(0, slash);
  const rest = terminal.slice(slash + 1);
  const meshMatch = ctx.machines.find((m) => m.name.toLowerCase() === prefix.toLowerCase() || m.hostId === prefix);
  if (meshMatch !== undefined && rest !== "") {
    return { terminal: rest, machine: meshMatch.hostId };
  }
  return { terminal, machine: undefined };
}

function splitOutputLines(bytes: Uint8Array, separator = "\n"): { readonly rows: string[]; readonly cut: boolean } {
  const all = Buffer.from(bytes).toString("utf8").split(separator);
  const cut = bytes.length >= OUTPUT_BUDGET;
  const rows = (cut ? all.slice(0, -1) : all).filter(Boolean);
  return { rows, cut };
}

function summarizeCall(toolName: string, args: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [toolName];
  for (const key of ["machine", "action", "terminal", "path", "command"]) {
    const val = args[key];
    if (typeof val === "string" && val !== "") {
      parts.push(`${key}=${val.slice(0, 80)}`);
    }
  }
  const argv = args["argv"];
  if (Array.isArray(argv) && typeof argv[0] === "string" && argv[0] !== "") {
    parts.push(`argv0=${argv[0].slice(0, 80)}`);
  }
  return parts.join(" ").slice(0, 200);
}

export async function executeMcpTool(params: {
  readonly name: string;
  readonly args: unknown;
  readonly ctx: ActiveDeviceContext;
  readonly pool: HcPool;
  readonly store: McpStore;
  readonly config: McpGatewayConfig;
  readonly maxTimeoutSec: number;
  readonly signal: AbortSignal;
  readonly now: () => number;
}): Promise<ToolCallExecution> {
  const { name, ctx, pool, store, config, maxTimeoutSec, signal, now } = params;
  const args: Readonly<Record<string, unknown>> = isRecord(params.args) ? params.args : {};
  const startedAt = now();
  let targetHostId = "-";
  const summary = summarizeCall(name, args);

  const recordAudit = (decision: "allow" | "deny" | "error"): void => {
    store.insertAuditLog({
      ts: new Date(now()).toISOString(),
      deviceId: ctx.device.device_id,
      clientName: ctx.device.client_name,
      targetHostId,
      toolName: name,
      summary,
      decision,
      durationMs: Math.max(0, now() - startedAt),
    });
  };

  try {
    const value = await runTool();
    recordAudit("allow");
    return { text: JSON.stringify(value), isError: false };
  } catch (error) {
    const refused = error instanceof ToolRefusedError;
    recordAudit(refused ? "deny" : "error");
    const payload =
      error instanceof HcRpcError
        ? { error: error.kind, message: error.message }
        : { error: refused ? "refused" : "failed", message: error instanceof Error ? error.message : String(error) };
    return { text: JSON.stringify(payload), isError: true };
  }

  async function runTool(): Promise<unknown> {
    if (name === "list_machines") {
      const meshEntries = ctx.machines.map((m) => ({
        name: m.name,
        hostId: m.hostId,
        online: config.checkOnlineHost === undefined ? null : config.checkOnlineHost(m.hostId),
        source: "mesh",
      }));
      const meshHostIds = new Set(ctx.machines.map((m) => m.hostId));
      const seen = new Set(meshEntries.map((m) => m.name.toLowerCase()));
      const extras: Array<Record<string, unknown>> = [];
      try {
        const outcome = await pool.call(ctx, "machine.list", {}, { signal });
        targetHostId = outcome.targetHostId;
        for (const m of outcome.result.machines) {
          const lower = m.name.toLowerCase();
          if (lower === "local") continue;
          const dialedHostId = meshLineHostId(m);
          if (dialedHostId !== undefined && meshHostIds.has(dialedHostId)) continue;
          if (seen.has(lower)) continue;
          seen.add(lower);
          extras.push({ name: m.name, host: m.host, state: m.state, source: "hc" });
        }
      } catch {
        // Return mesh members even if no host answers machine.list.
      }
      return { meshId: ctx.device.mesh_id, machines: [...meshEntries, ...extras] };
    }

    if (name === "list_templates") {
      const machine = optString(args, "machine");
      if (machine !== undefined) {
        const outcome = await pool.call(ctx, "templates.list", {}, { machine, signal });
        targetHostId = outcome.targetHostId;
        return {
          machine: outcome.targetHostName,
          hostId: outcome.targetHostId,
          templates: outcome.result.templates,
        };
      }
      const onlineHosts = ctx.machines.filter((m) => config.checkOnlineHost?.(m.hostId) !== false);
      const targets = onlineHosts.length > 0 ? onlineHosts : ctx.machines;
      const results = await Promise.all(
        targets.map(async (host) => {
          try {
            const result = await pool.callOnHost(ctx, host, "templates.list", {}, { signal });
            return { machine: host.name, hostId: host.hostId, templates: result.templates };
          } catch {
            return undefined;
          }
        }),
      );
      const machines = results.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
      if (machines[0] !== undefined) targetHostId = machines[0].hostId;
      return { machines };
    }

    if (name === "list_terminals") {
      const machine = optString(args, "machine");
      const all = args["all"] === true;
      const labels = optStringMap(args, "labels");
      const rpcParams = { ...(all ? { all: true } : {}), ...(labels === undefined ? {} : { labels }) };
      const meshByHostId = new Map(ctx.machines.map((m) => [m.hostId, m]));
      const meshByLowerName = new Map(ctx.machines.map((m) => [m.name.toLowerCase(), m]));
      if (machine !== undefined) {
        const outcome = await pool.call(ctx, "terminal.list", rpcParams, { machine, signal });
        targetHostId = outcome.targetHostId;
        const hostMachinesByLower = new Map((outcome.result.machines ?? []).map((m) => [m.name.toLowerCase(), m]));
        const terminals = outcome.result.terminals.filter((term) => {
          const slash = term.address.indexOf("/");
          if (slash <= 0) return true;
          const machineView = hostMachinesByLower.get(term.address.slice(0, slash).toLowerCase());
          const dialedHostId = machineView !== undefined ? meshLineHostId(machineView) : undefined;
          return dialedHostId === undefined || !meshByHostId.has(dialedHostId);
        });
        return { machine: outcome.targetHostName, hostId: outcome.targetHostId, terminals };
      }
      const onlineHosts = ctx.machines.filter((m) => config.checkOnlineHost?.(m.hostId) !== false);
      const targets = onlineHosts.length > 0 ? onlineHosts : ctx.machines;
      const results = await Promise.all(
        targets.map(async (host) => {
          try {
            const result = await pool.callOnHost(ctx, host, "terminal.list", rpcParams, { signal });
            return { host, terminals: result.terminals, machines: result.machines ?? [] };
          } catch {
            return undefined;
          }
        }),
      );
      const combined: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      for (const entry of results) {
        if (entry === undefined) continue;
        if (targetHostId === "-") targetHostId = entry.host.hostId;
        for (const term of entry.terminals) {
          if (term.address.includes("/")) continue;
          const dedupKey = `mesh:${entry.host.hostId}/${term.address}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          combined.push({
            ...term,
            machine: entry.host.name,
            hostId: entry.host.hostId,
            clusterAddress: `${entry.host.name}/${term.address}`,
          });
        }
      }
      for (const entry of results) {
        if (entry === undefined) continue;
        const hostMachinesByLower = new Map(entry.machines.map((m) => [m.name.toLowerCase(), m]));
        for (const term of entry.terminals) {
          const slash = term.address.indexOf("/");
          if (slash <= 0) continue;
          const prefix = term.address.slice(0, slash);
          const localAddr = term.address.slice(slash + 1);
          const lowerPrefix = prefix.toLowerCase();
          const machineView = hostMachinesByLower.get(lowerPrefix);
          const dialedHostId = machineView !== undefined ? meshLineHostId(machineView) : undefined;
          const targetMesh =
            dialedHostId !== undefined
              ? meshByHostId.get(dialedHostId)
              : machineView === undefined
                ? meshByLowerName.get(lowerPrefix)
                : undefined;
          if (targetMesh !== undefined) {
            const dedupKey = `mesh:${targetMesh.hostId}/${localAddr}`;
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            combined.push({
              ...term,
              machine: targetMesh.name,
              hostId: targetMesh.hostId,
              clusterAddress: `${targetMesh.name}/${localAddr}`,
            });
            continue;
          }
          const dedupKey = `hc:${lowerPrefix}/${localAddr}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          combined.push({
            ...term,
            machine: entry.host.name,
            hostId: entry.host.hostId,
            clusterAddress: term.address,
          });
        }
      }
      return { terminals: combined };
    }

    if (name === "get_terminal") {
      const rawTerminal = reqString(args, "terminal");
      const target = resolveTerminalTarget(ctx, rawTerminal, optString(args, "machine"));
      const outcome = await pool.call(
        ctx,
        "terminal.get",
        { terminal: target.terminal },
        { machine: target.machine, signal },
      );
      targetHostId = outcome.targetHostId;
      return { machine: outcome.targetHostName, hostId: outcome.targetHostId, ...outcome.result };
    }

    if (name === "read_terminal") {
      const rawTerminal = reqString(args, "terminal");
      const target = resolveTerminalTarget(ctx, rawTerminal, optString(args, "machine"));
      const lines = optInt(args, "lines", 0, 100_000);
      const outcome = await pool.call(
        ctx,
        "terminal.read",
        { terminal: target.terminal, ...(lines === undefined ? {} : { lines }) },
        { machine: target.machine, signal },
      );
      targetHostId = outcome.targetHostId;
      return outcome.result;
    }

    if (name === "run_terminal") {
      const argv = optStringArray(args, "argv");
      const rawCommand = args["command"];
      if (rawCommand !== undefined && (typeof rawCommand !== "string" || rawCommand === "")) {
        throw new ToolRefusedError("command must be a non-empty string");
      }
      const command = rawCommand;
      if (argv !== undefined && command !== undefined) {
        throw new ToolRefusedError("run_terminal accepts either argv or command, not both");
      }
      const machine = optString(args, "machine");
      const cwd = optString(args, "cwd");
      const termName = optString(args, "name");
      const labels = optStringMap(args, "labels");
      const outliveParent = args["outliveParent"] === undefined ? true : Boolean(args["outliveParent"]);
      const wait = optBool(args, "wait");
      const rm = optBool(args, "rm");
      const keep = optBool(args, "keep");
      const requestedTimeout = optInt(args, "timeoutSeconds", 1, MAX_EXEC_TIMEOUT_SEC);
      const waitTimeout =
        wait === true
          ? Math.min(requestedTimeout ?? Math.min(DEFAULT_WAIT_TIMEOUT_SEC, maxTimeoutSec), maxTimeoutSec)
          : undefined;
      // Template launches allow up to 60s for agent readiness before optional wait starts.
      const timeoutMs =
        waitTimeout !== undefined
          ? (waitTimeout + (argv !== undefined ? TEMPLATE_READY_BUFFER_SEC : 5)) * 1000
          : argv !== undefined
            ? TEMPLATE_LAUNCH_TIMEOUT_MS
            : undefined;
      const outcome = await pool.call(
        ctx,
        "terminal.run",
        {
          ...(argv === undefined ? {} : { argv }),
          ...(command === undefined ? {} : { line: command }),
          ...(cwd === undefined ? {} : { cwd }),
          ...(termName === undefined ? {} : { name: termName }),
          ...(labels === undefined ? {} : { labels }),
          ...(wait === undefined ? {} : { wait }),
          ...(waitTimeout === undefined ? {} : { timeout: waitTimeout }),
          ...(rm === undefined ? {} : { rm }),
          ...(keep === undefined ? {} : { keep }),
          outlive_parent: outliveParent,
        },
        { machine, signal, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
      );
      targetHostId = outcome.targetHostId;
      return { machine: outcome.targetHostName, hostId: outcome.targetHostId, ...outcome.result };
    }

    if (name === "exec_command") {
      const command = reqString(args, "command");
      const machine = optString(args, "machine");
      const cwd = optString(args, "cwd");
      const requestedTimeout = optInt(args, "timeoutSeconds", 1, MAX_EXEC_TIMEOUT_SEC) ?? DEFAULT_EXEC_TIMEOUT_SEC;
      const timeout = Math.min(requestedTimeout, maxTimeoutSec);
      const outcome = await pool.call(
        ctx,
        "machine.exec",
        {
          line: command,
          ...(cwd === undefined ? {} : { cwd }),
          timeout,
        },
        { machine, signal, timeoutMs: (timeout + 5) * 1000 },
      );
      targetHostId = outcome.targetHostId;
      return {
        machine: outcome.targetHostName,
        hostId: outcome.targetHostId,
        exitCode: outcome.result.code ?? null,
        signal: outcome.result.signal ?? null,
        stdout: Buffer.from(outcome.result.stdout, "base64").toString("utf8"),
        stderr: Buffer.from(outcome.result.stderr, "base64").toString("utf8"),
        timedOut: outcome.result.timed_out,
        truncated: outcome.result.truncated,
        ms: outcome.result.ms,
      };
    }

    if (name === "send_terminal") {
      const rawTerminal = reqString(args, "terminal");
      const target = resolveTerminalTarget(ctx, rawTerminal, optString(args, "machine"));
      const force = optBool(args, "force");
      const wait = optBool(args, "wait");
      const ifStatus = optIdleOrWorking(args, "if");
      const requestedTimeout = optInt(args, "timeoutSeconds", 1, MAX_EXEC_TIMEOUT_SEC);
      if (args["interrupt"] === true) {
        const outcome = await pool.call(
          ctx,
          "terminal.interrupt",
          { terminal: target.terminal },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      const keys = args["keys"];
      if (Array.isArray(keys) && keys.length > 0) {
        if (!keys.every((k): k is string => typeof k === "string" && k !== "")) {
          throw new ToolRefusedError("keys must be an array of non-empty strings");
        }
        const outcome = await pool.call(
          ctx,
          "terminal.keys",
          { terminal: target.terminal, keys },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      if (typeof args["text"] === "string") {
        const waitTimeout =
          wait === true
            ? Math.min(requestedTimeout ?? Math.min(DEFAULT_WAIT_TIMEOUT_SEC, maxTimeoutSec), maxTimeoutSec)
            : undefined;
        const outcome = await pool.call(
          ctx,
          "terminal.send",
          {
            terminal: target.terminal,
            text: args["text"],
            ...(force === undefined ? {} : { force }),
            ...(ifStatus === undefined ? {} : { if: ifStatus }),
            ...(wait === undefined ? {} : { wait }),
            ...(waitTimeout === undefined ? {} : { timeout: waitTimeout }),
          },
          {
            machine: target.machine,
            signal,
            ...(waitTimeout === undefined ? {} : { timeoutMs: (waitTimeout + 5) * 1000 }),
          },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      throw new ToolRefusedError("send_terminal requires text, keys, or interrupt: true");
    }

    if (name === "wait_terminal") {
      const rawTerminal = reqString(args, "terminal");
      const target = resolveTerminalTarget(ctx, rawTerminal, optString(args, "machine"));
      const output = optString(args, "output");
      const requested = optInt(args, "timeoutSeconds", 1, MAX_EXEC_TIMEOUT_SEC) ?? Math.min(60, maxTimeoutSec);
      const timeout = Math.min(requested, maxTimeoutSec);
      const outcome = await pool.call(
        ctx,
        "terminal.wait",
        { terminal: target.terminal, ...(output === undefined ? {} : { output }), timeout },
        { machine: target.machine, signal, timeoutMs: (timeout + 5) * 1000 },
      );
      targetHostId = outcome.targetHostId;
      return outcome.result;
    }

    if (name === "manage_terminal") {
      const action = reqString(args, "action");
      const rawTerminal = reqString(args, "terminal");
      const target = resolveTerminalTarget(ctx, rawTerminal, optString(args, "machine"));
      if (action === "kill") {
        const outcome = await pool.call(
          ctx,
          "terminal.kill",
          { terminal: target.terminal },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      if (action === "rm") {
        const outcome = await pool.call(
          ctx,
          "terminal.rm",
          { terminal: target.terminal },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      if (action === "label") {
        const labels = optStringMap(args, "labels");
        if (labels === undefined) throw new ToolRefusedError("manage_terminal action='label' requires labels");
        const outcome = await pool.call(
          ctx,
          "terminal.label",
          { terminal: target.terminal, labels },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      if (action === "keep") {
        const keep = args["keep"] === undefined ? true : Boolean(args["keep"]);
        const outcome = await pool.call(
          ctx,
          "terminal.keep",
          { terminal: target.terminal, keep },
          { machine: target.machine, signal },
        );
        targetHostId = outcome.targetHostId;
        return outcome.result;
      }
      throw new ToolRefusedError(`unsupported manage_terminal action: ${action}`);
    }

    if (name === "read_file") {
      const path = reqString(args, "path");
      const cwd = optString(args, "cwd");
      if (touchesState(path, cwd)) throw new ToolRefusedError("access to doriface-host private state is prohibited");
      const offset = optInt(args, "offset", 1, 10_000_000);
      const limit = optInt(args, "limit", 1, 10_000_000);
      const outcome = await pool.call(
        ctx,
        "file.read",
        {
          path,
          ...(cwd === undefined ? {} : { cwd }),
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        },
        { machine: optString(args, "machine"), signal },
      );
      targetHostId = outcome.targetHostId;
      return outcome.result;
    }

    if (name === "write_file") {
      const path = reqString(args, "path");
      const content = args["content"];
      if (typeof content !== "string") throw new ToolRefusedError("content must be a string");
      const cwd = optString(args, "cwd");
      if (touchesState(path, cwd)) throw new ToolRefusedError("access to doriface-host private state is prohibited");
      const outcome = await pool.call(
        ctx,
        "file.write",
        {
          path,
          data: Buffer.from(content, "utf8").toString("base64"),
          ...(cwd === undefined ? {} : { cwd }),
        },
        { machine: optString(args, "machine"), signal },
      );
      targetHostId = outcome.targetHostId;
      return outcome.result;
    }

    if (name === "edit_file") {
      const path = reqString(args, "path");
      const cwd = optString(args, "cwd");
      if (touchesState(path, cwd)) throw new ToolRefusedError("access to doriface-host private state is prohibited");
      const rawEdits = args["edits"];
      if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
        throw new ToolRefusedError("edits must be a non-empty array");
      }
      const edits: Edit[] = [];
      for (const item of rawEdits) {
        if (!isRecord(item) || typeof item["old"] !== "string" || typeof item["new"] !== "string") {
          throw new ToolRefusedError("each edit must have string old and new fields");
        }
        edits.push({ old: item["old"], new: item["new"] });
      }
      const outcome = await pool.call(
        ctx,
        "file.edit",
        { path, edits, ...(cwd === undefined ? {} : { cwd }) },
        { machine: optString(args, "machine"), signal },
      );
      targetHostId = outcome.targetHostId;
      return outcome.result;
    }

    if (name === "search_files") {
      const action = reqString(args, "action");
      const path = reqString(args, "path");
      const cwd = optString(args, "cwd");
      if (touchesState(path, cwd)) throw new ToolRefusedError("access to doriface-host private state is prohibited");
      const machine = optString(args, "machine");
      const runFileScript = async (script: string, values: readonly string[]) => {
        const execParams: MachineExecParams = {
          argv: ["sh", "-c", script, "sh", ...values],
          ...(cwd === undefined ? {} : { cwd }),
          timeout: Math.min(60, maxTimeoutSec),
        };
        const outcome = await pool.call(ctx, "machine.exec", execParams, { machine, signal });
        targetHostId = outcome.targetHostId;
        const stderr = Buffer.from(outcome.result.stderr, "base64").toString("utf8").trim();
        if (outcome.result.code === 3) throw new ToolRefusedError(`${path}: no such file or directory`);
        if (outcome.result.code === 4) throw new ToolRefusedError(`${path}: not a directory`);
        if (outcome.result.timed_out) throw new ToolRefusedError("search timed out");
        if (outcome.result.code !== 0) {
          throw new ToolRefusedError(stderr === "" ? `${path}: exited ${String(outcome.result.code)}` : stderr);
        }
        return { out: Buffer.from(outcome.result.stdout, "base64"), err: stderr };
      };

      if (action === "stat") {
        const { out } = await runFileScript(FILE_SCRIPTS.stat, [path]);
        const { rows } = splitOutputLines(out);
        return { path, ...statLine(rows[0] ?? "") };
      }
      if (action === "list") {
        const { out } = await runFileScript(FILE_SCRIPTS.list, [path]);
        const { rows, cut } = splitOutputLines(out, "\0");
        const more = rows.at(-1) === "more" || cut;
        const entries = (more ? rows.slice(0, -1) : rows).map((row) => {
          const idx = row.indexOf("\t", row.indexOf("\t", row.indexOf("\t") + 1) + 1);
          const meta = statLine(row.slice(0, idx));
          return { name: row.slice(idx + 1), type: meta.type, size: meta.size, mtime: meta.mtime };
        });
        return { path, entries, more };
      }
      if (action === "glob") {
        const pattern = reqString(args, "pattern");
        const { out } = await runFileScript(FILE_SCRIPTS.glob, [path, pattern]);
        const { rows, cut } = splitOutputLines(out);
        return { paths: rows.slice(0, LIST_LIMIT), more: rows.length > LIST_LIMIT || cut };
      }
      if (action === "grep") {
        const pattern = reqString(args, "pattern");
        const flag = args["ignoreCase"] === true ? "-i" : "-s";
        const { out, err } = await runFileScript(FILE_SCRIPTS.grep, [path, pattern, flag]);
        const { rows, cut } = splitOutputLines(out);
        const matches = rows.map((row) => {
          const nul = row.indexOf("\0");
          const colon = row.indexOf(":", nul + 1);
          return { path: row.slice(0, nul), line: Number(row.slice(nul + 1, colon)), text: row.slice(colon + 1) };
        });
        return {
          matches: matches.slice(0, MATCH_LIMIT),
          more: matches.length > MATCH_LIMIT || cut,
          ...(/grep-exit 2/u.test(err) ? { incomplete: true } : {}),
        };
      }
      throw new ToolRefusedError(`unsupported search_files action: ${action}`);
    }

    throw new ToolRefusedError(`unknown tool: ${name}`);
  }
}
