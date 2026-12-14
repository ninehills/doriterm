import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Step = { name?: string; run?: string; uses?: string; env?: Record<string, string> };
type Job = { steps: Step[] };
type Workflow = { jobs: Record<string, Job> };

const ROOT = join(import.meta.dir, "..", "..");
const workflow = (name: string): Workflow =>
  Bun.YAML.parse(readFileSync(join(ROOT, ".github", "workflows", name), "utf8")) as Workflow;

const SHIPS = (step: Step): boolean =>
  (step.uses?.startsWith("actions/upload-artifact") ?? false) ||
  (step.run?.includes("zip -qrX") ?? false) ||
  (step.run?.includes("electron-builder") ?? false);

// deploy-web.yml's build still uploads from the build job; its split is the deploy workflows' change (#3832).
const legacy: readonly [string, string, readonly string[]][] = [["deploy-web.yml", "build", ["apps/web/dist"]]];

for (const [file, jobName, dirs] of legacy) {
  test(`${file} ${jobName}: source maps are stripped before the build ships and Sentry stays disabled`, () => {
    const job = workflow(file).jobs[jobName];
    if (job === undefined) throw new Error(`${file} has no ${jobName} job`);
    const build = job.steps.findIndex((step) => step.env?.["DORITERM_SENTRY_SOURCEMAPS"] === "1");
    const strip = job.steps.findIndex((step) => step.run?.includes(".github/scripts/sentry-sourcemaps.ts") ?? false);
    const ships = job.steps.findIndex(SHIPS);
    expect(build).toBeGreaterThanOrEqual(0);
    expect(strip).toBeGreaterThan(build);
    if (ships >= 0) expect(ships).toBeGreaterThan(strip);
    const stripStep = job.steps[strip];
    for (const dir of dirs) expect(stripStep?.run).toContain(`sentry-sourcemaps.ts ${dir} SENTRY_PROJECT_APP`);
    expect(stripStep?.env?.["SENTRY_AUTH_TOKEN"]).toBe("");
    expect(stripStep?.env?.["SENTRY_ORG"]).toBe("");
    expect(stripStep?.env?.["SENTRY_PROJECT_APP"]).toBe("");
    expect(job.steps[build]?.env?.["VITE_SENTRY_DSN"]).toBe("");
    if (job.steps[build]?.env?.["SENTRY_DSN_APP"] !== undefined) {
      expect(job.steps[build]?.env?.["SENTRY_DSN_APP"]).toBe("");
    }
    if (job.steps[build]?.env?.["SENTRY_DSN_HOST"] !== undefined) {
      expect(job.steps[build]?.env?.["SENTRY_DSN_HOST"]).toBe("");
    }
  });
}

// release.yml's builds inject the debug ids offline and hand the maps to the sentry job while keeping Sentry disabled.
const builds: readonly [string, readonly string[]][] = [
  ["web", ["apps/web/dist"]],
  ["desktop", ["apps/web/dist", "apps/desktop/dist/app"]],
  ["desktop-mac-arm64", ["apps/web/dist", "apps/desktop/dist/app"]],
  ["desktop-mac-x64", ["apps/web/dist", "apps/desktop/dist/app"]],
];
const release = workflow("release.yml");

for (const [jobName, dirs] of builds) {
  test(`release.yml ${jobName}: source maps are handed over without the token, stripped before shipping, and Sentry stays disabled`, () => {
    const job = release.jobs[jobName];
    if (job === undefined) throw new Error(`release.yml has no ${jobName} job`);
    expect(JSON.stringify(job)).not.toContain("SENTRY_AUTH_TOKEN }}");
    const build = job.steps.findIndex((step) => step.env?.["DORITERM_SENTRY_SOURCEMAPS"] === "1");
    const prepare = job.steps.findIndex((step) => step.run?.includes("sentry-sourcemaps.ts prepare") ?? false);
    const handed = job.steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact") ?? false);
    const ships = job.steps.findIndex((step, i) => i > handed && SHIPS(step));
    expect(build).toBeGreaterThanOrEqual(0);
    expect(prepare).toBeGreaterThan(build);
    expect(handed).toBeGreaterThan(prepare);
    if (ships >= 0) expect(ships).toBeGreaterThan(prepare);
    for (const dir of dirs) expect(job.steps[prepare]?.run).toContain(`sentry-sourcemaps.ts prepare ${dir} `);
    expect(job.steps[build]?.env?.["VITE_SENTRY_DSN"]).toBe("");
    if (job.steps[build]?.env?.["SENTRY_DSN_APP"] !== undefined) {
      expect(job.steps[build]?.env?.["SENTRY_DSN_APP"]).toBe("");
    }
    if (job.steps[build]?.env?.["SENTRY_DSN_HOST"] !== undefined) {
      expect(job.steps[build]?.env?.["SENTRY_DSN_HOST"]).toBe("");
    }
  });
}

test("release.yml's sentry job runs with Sentry credentials disabled while keeping the release gate wired", () => {
  const job = release.jobs["sentry"];
  const upload = job?.steps.find((step) => step.run?.includes("sentry-sourcemaps.ts upload"));
  expect(upload?.env?.["SENTRY_AUTH_TOKEN"]).toBe("");
  expect(upload?.env?.["SENTRY_ORG"]).toBe("");
  expect(upload?.env?.["SENTRY_PROJECT_APP"]).toBe("");
  expect(upload?.run).toContain('upload "$RUNNER_TEMP/sourcemaps" SENTRY_PROJECT_APP "doriterm-app@$VERSION"');
  const download = job?.steps.find((step) => step.uses?.startsWith("actions/download-artifact"));
  expect((download as { with?: Record<string, string> } | undefined)?.with?.["pattern"]).toBe("sourcemaps-*");
  for (const gated of ["sign", "mirror-staging"]) {
    expect((release.jobs[gated] as { needs?: string[] } | undefined)?.needs).toContain("sentry");
  }
});

test("no DSN, token, org slug or Sentry secret reference is written into a tracked workflow or config", () => {
  for (const file of ["deploy-web.yml", "release.yml"]) {
    const text = readFileSync(join(ROOT, ".github", "workflows", file), "utf8");
    expect(text).not.toMatch(/https:\/\/[0-9a-f]+@[\w.]*ingest[\w.]*sentry\.io/);
    expect(text).not.toMatch(/sntr[ysu]_[\w=]+/);
    expect(text).not.toMatch(/\b(?:secrets|vars)\.SENTRY_/);
  }
});
