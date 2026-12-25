import { readdirSync, readFileSync } from "node:fs";

const hasCode = (error: unknown, ...codes: readonly string[]): boolean =>
  error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  /** When it started (ps's lstart on macOS, /proc starttime ticks on Linux): with its pid, it names one process. */
  readonly started: string;
  readonly command: string;
}

/**
 * Every process of the machine with its parent, group and start time. Linux reads them from /proc, so a teardown runs
 * where no `ps` is installed (a slim container); macOS has no /proc and asks the system's own /bin/ps, by its path.
 */
export async function processTable(): Promise<{ rows: ProcessRow[]; self: number }> {
  if (process.platform === "linux") return { rows: procTable(), self: process.pid };
  const ps = Bun.spawn(["/bin/ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="], {
    env: { ...process.env, LC_ALL: "C" },
    stdout: "pipe",
    stderr: "inherit",
  });
  const [text, code] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
  if (code !== 0) throw new Error(`ps exited ${code}`);
  const rows = text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.*)$/.exec(line);
    if (match === null) return [];
    const [, pid, ppid, pgid, state, started, command] = match;
    // Zombies have already exited and cannot fork or hold resources; only their parent can reap their status.
    if (state?.startsWith("Z")) return [];
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        pgid: Number(pgid),
        started: (started ?? "").replace(/\s+/g, " "),
        command: command ?? "",
      },
    ];
  });
  return { rows, self: ps.pid };
}

/**
 * One process from /proc/<pid>/stat and cmdline, or undefined for one gone, a zombie, or another user's. Its start time
 * is the stat's starttime in clock ticks since boot: with the pid, it names one process even if the pid is reused.
 */
function procRow(pid: number): ProcessRow | undefined {
  let stat: string;
  let argv: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    argv = readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT", "ESRCH", "EACCES", "EPERM")) return undefined;
    throw error;
  }
  // The command name in parentheses may hold spaces and parentheses; the fields after its last ")" are fixed.
  const close = stat.lastIndexOf(")");
  const fields = stat.slice(close + 2).split(" ");
  const [state, ppid, pgid] = fields;
  const started = fields[19];
  if (state === undefined || state === "Z" || started === undefined) return undefined;
  const command = argv
    .split("\0")
    .filter((part) => part !== "")
    .join(" ");
  return {
    pid,
    ppid: Number(ppid),
    pgid: Number(pgid),
    started: `ticks ${started}`,
    command: command === "" ? stat.slice(stat.indexOf("(") + 1, close) : command,
  };
}

function procTable(): ProcessRow[] {
  return readdirSync("/proc").flatMap((entry) => {
    const pid = Number(entry);
    const row = Number.isInteger(pid) ? procRow(pid) : undefined;
    return row === undefined ? [] : [row];
  });
}

/** The live processes below `roots` in `rows`, the roots excluded. */
export function descendants(roots: ReadonlySet<number>, rows: readonly ProcessRow[]): ProcessRow[] {
  const found: ProcessRow[] = [];
  const seen = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (seen.has(row.pid) || !seen.has(row.ppid)) continue;
      seen.add(row.pid);
      found.push(row);
      grew = true;
    }
  }
  return found;
}
