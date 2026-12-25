#!/usr/bin/env bun
// The standing E2B dispatcher (doriterm#3257, #3870): one process that finds dev's CI and Deploy web runs and serves
// their routed jobs with dispatcher.ts, so no per-run job polls GitHub (#3297, #3659). It runs outside Actions as a user
// service on one Linux machine; deploying it means checking out a dev commit there, `bun install --frozen-lockfile
// --filter doriterm-ci-e2b`, and restarting the service, whose start script reads the two credentials into the
// environment and calls main() (or runs this file with them set).
//
// Finding runs: every DISCOVER_MS it lists dev's queued and pending runs, conditional GETs that cost nothing while a
// list is unchanged, and every BACKSTOP_MS its in-progress, waiting and requested runs too (a run whose first job
// started elsewhere). A new run is not always listed as queued at once: run 49492980015 first appeared there 49 s after
// it was created, while its Deploy web sibling was found in 5 s (doriterm#3870), and the poller before this one listed
// pending, waiting and requested runs too. Listing a run only adds it; a job still gets a runner once it is queued.
// A run it finds is read at once, so the jobs at the start of a run get their runners within seconds instead of the
// next round's turn; the open runs are then read in rounds spaced by dispatcher.ts. Runs created before SINCE are left alone (a
// restart picks up the last hours with SINCE; a job whose runner is registered already answers 409 and is left alone).
// Env: APP_ID, APP_PRIVATE_KEY, RUNNER_GROUP_ID, E2B_API_KEY, SINCE (an ISO time).
import type { Budget, GitHub, ListedRun, RunStatus } from "./github.ts";
import { realClock, type Clock, type Dispatcher } from "./dispatcher.ts";

export const DISCOVER_MS = 2_000;
export const BACKSTOP_MS = 30_000;
export const FIND_RETRY_MAX_MS = 60_000;
/** The lists read every turn, and the ones read every BACKSTOP_MS. */
export const FAST: readonly RunStatus[] = ["queued", "pending"];
export const BACKSTOP: readonly RunStatus[] = ["in_progress", "waiting", "requested"];
/** Below this share of the hour's limit, looking for runs slows down... */
export const DISCOVERY_FLOOR = 0.2;
/** ...so that it would spend at most this share of what is left even if every list it read had changed. */
export const DISCOVERY_SHARE = 0.25;
export const WORKFLOWS: readonly string[] = [".github/workflows/ci.yml", ".github/workflows/deploy-web.yml"];

/**
 * How long to wait before looking for runs again: DISCOVER_MS while more than DISCOVERY_FLOOR of the hour's limit is
 * left (an unchanged list costs nothing), else slow enough that FAST's reads would spend at most DISCOVERY_SHARE of it.
 */
export function discoverySpacing(budget: Budget | undefined, now: number): number {
  if (budget === undefined || budget.remaining >= budget.limit * DISCOVERY_FLOOR) return DISCOVER_MS;
  const untilReset = Math.max(budget.resetAt - now, 1_000);
  return Math.max(DISCOVER_MS, Math.ceil((untilReset * FAST.length) / Math.max(1, budget.remaining * DISCOVERY_SHARE)));
}

export type PollerDeps = {
  gh: Pick<GitHub, "devRuns" | "budget">;
  dispatch: Dispatcher;
  since: number;
  clock?: Clock;
  log?: (line: string) => void;
};

export function poller(deps: PollerDeps) {
  const clock = deps.clock ?? realClock;
  const log = deps.log ?? ((line: string) => console.log(line));
  const { gh, dispatch } = deps;
  const seen = new Set<string>();
  let lastBackstop = Number.NEGATIVE_INFINITY;
  let findRetryAt = 0;
  let findRetryMs = DISCOVER_MS;
  let nextRoundAt = 0;

  const wanted = (run: ListedRun): boolean =>
    WORKFLOWS.includes(run.path) && run.event !== "pull_request" && Date.parse(run.created_at) >= deps.since;

  /** The runs not seen before, added to the dispatcher. */
  async function find(): Promise<string[]> {
    const backstop = clock.now() - lastBackstop >= BACKSTOP_MS;
    const lists = await Promise.all([...FAST, ...(backstop ? BACKSTOP : [])].map((status) => gh.devRuns(status)));
    if (backstop) lastBackstop = clock.now();
    const found: string[] = [];
    for (const run of lists.flat()) {
      const id = String(run.id);
      if (seen.has(id) || !wanted(run)) continue;
      seen.add(id);
      if (!dispatch.add(id, run.head_sha)) continue;
      found.push(id);
      log(
        `${new Date(clock.now()).toISOString()} found ${id} ${run.path.split("/").pop()} ${run.event} ${run.head_sha.slice(0, 8)}`,
      );
    }
    return found;
  }

  /** One turn: look for new runs and read them at once, then a round over every open run when one is due. */
  async function step(): Promise<void> {
    if (clock.now() >= findRetryAt) {
      try {
        const found = await find();
        findRetryMs = DISCOVER_MS;
        await Promise.all(found.map((id) => dispatch.readNow(id)));
      } catch (error) {
        findRetryAt = clock.now() + findRetryMs;
        log(`finding runs failed, trying again in ${findRetryMs / 1000} s: ${String(error).slice(0, 160)}`);
        findRetryMs = Math.min(findRetryMs * 2, FIND_RETRY_MAX_MS);
      }
    }
    if (clock.now() >= nextRoundAt) {
      await dispatch.round();
      nextRoundAt = clock.now() + dispatch.spacing();
    }
  }

  return {
    step,
    /** The wait before the next step. */
    spacing: () => discoverySpacing(gh.budget(), clock.now()),
    run: async (): Promise<never> => {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one step after another, for as long as the service runs
        await step();
        // oxlint-disable-next-line no-await-in-loop -- the wait between steps
        await clock.sleep(discoverySpacing(gh.budget(), clock.now()));
      }
    },
  };
}

/** The service's entry: the dispatcher from the environment, serving dev's runs for as long as the process lives. */
export async function main(): Promise<never> {
  const { fromEnv, required } = await import("./dispatch.ts");
  const since = Date.parse(required("SINCE"));
  if (Number.isNaN(since)) throw new Error("SINCE is not an ISO time");
  const { gh, dispatch } = fromEnv();
  console.log(`${new Date().toISOString()} poller serving dev runs created since ${new Date(since).toISOString()}`);
  return poller({ gh, dispatch, since }).run();
}

if (import.meta.main) await main();
