#!/usr/bin/env bun
/**
 * `bun perf/matrix.ts smoke|nightly` (#3459 M2): which scenarios, engines and rounds a CI run of perf/run.ts measures,
 * printed as run.ts arguments, one per line. Before printing, it lists the harness's tests (`playwright test --list`, no
 * browser and no server) and exits 1 naming any scenario or project the matrix asks for that does not exist, so a renamed
 * scenario fails the job instead of silently leaving the smoke.
 *
 *   mapfile -t matrix < <(bun perf/matrix.ts smoke)
 *   bun perf/run.ts "${matrix[@]}" --ref base=<sha> --build candidate=<dist> --compare base
 */

export interface Matrix {
  readonly projects: readonly string[];
  /** Scenario titles, or every scenario the projects list. */
  readonly scenarios: readonly string[] | "all";
  readonly rounds: number;
}

export const MATRICES = {
  /**
   * Every pull request that changes the web client: one scenario per kind the A/A-calibrated gates (budgets.json `gates`)
   * hold, on the Chromium phone profile, whose CDP numbers (cpuMs, restyled) are the gated ones. A tap that mounts a
   * terminal (agent-open), a live streaming terminal (space-tab-open), the list the most restyles came from
   * (settings-Keybindings-scroll) and key -> glyph (type-latin). Five rounds: the gates' A/A runs used five.
   */
  smoke: {
    projects: ["chromium-phone"],
    scenarios: ["agent-open", "space-tab-open", "settings-Keybindings-scroll", "type-latin"],
    rounds: 5,
  },
  /** Nightly: every scenario on both phone engines, the matrix #3459's baselines were measured on. */
  nightly: { projects: ["chromium-phone", "webkit-phone"], scenarios: "all", rounds: 5 },
} as const satisfies Record<string, Matrix>;

export type MatrixName = keyof typeof MATRICES;

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The --grep that selects exactly these scenarios. Playwright matches it against the title path (project, file and
 * title joined by spaces), so each name is anchored to the end and to a space before it: `type-latin` never selects
 * `type-latin-rtt150`.
 */
export const grepFor = (scenarios: readonly string[]): string => `(?:^| )(?:${scenarios.map(escape).join("|")})$`;

/** Each project's scenario titles, from `playwright test --list` (`  [project] › file:line:col › title`). */
export function listed(text: string): Map<string, Set<string>> {
  const projects = new Map<string, Set<string>>();
  for (const match of text.matchAll(/^\s*\[([^\]]+)\] › \S+ › (.+)$/gm)) {
    const [, project = "", title = ""] = match;
    const titles = projects.get(project) ?? new Set<string>();
    titles.add(title.trim());
    projects.set(project, titles);
  }
  return projects;
}

/** What the matrix asks for that the harness does not have: `<project> <scenario>` or `<project> (no such project)`. */
export function unresolved(matrix: Matrix, projects: Map<string, Set<string>>): string[] {
  return matrix.projects.flatMap((project) => {
    const titles = projects.get(project);
    if (titles === undefined || titles.size === 0) return [`${project} (no such project)`];
    if (matrix.scenarios === "all") return [];
    return matrix.scenarios.filter((scenario) => !titles.has(scenario)).map((scenario) => `${project} ${scenario}`);
  });
}

/** perf/run.ts's arguments for the matrix; the builds, --compare and --out are the caller's. */
export const runArgs = (matrix: Matrix): string[] => [
  "--rounds",
  String(matrix.rounds),
  ...matrix.projects.flatMap((project) => ["--project", project]),
  ...(matrix.scenarios === "all" ? [] : ["--grep", grepFor(matrix.scenarios)]),
];

const isMatrixName = (name: string | undefined): name is MatrixName =>
  name !== undefined && Object.hasOwn(MATRICES, name);

if (import.meta.main) {
  const name = Bun.argv[2];
  if (!isMatrixName(name)) {
    console.error(`usage: bun perf/matrix.ts ${Object.keys(MATRICES).join("|")}`);
    process.exit(2);
  }
  const matrix = MATRICES[name];
  const list = Bun.spawn(
    ["bunx", "playwright", "test", "-c", "perf/playwright.config.ts", "--list", ...runArgs(matrix).slice(2)],
    { cwd: `${import.meta.dir}/..`, stdio: ["ignore", "pipe", "inherit"] },
  );
  const [code, text] = await Promise.all([list.exited, new Response(list.stdout).text()]);
  const missing = code === 0 ? unresolved(matrix, listed(text)) : [`playwright test --list exited ${code}`];
  if (missing.length > 0) {
    console.error(`perf matrix ${name}: the harness has no ${missing.join(", ")}`);
    process.exit(1);
  }
  console.log(runArgs(matrix).join("\n"));
}
