import type { Page } from "@playwright/test";
import { scriptSource } from "./attribution.ts";

/** One script a long animation frame ran (LoAF `scripts`), named by `scriptSource`. */
export interface FrameScript {
  readonly source: string;
  /** What called it: `BUTTON#back.onclick`, `Window.requestAnimationFrame`, `Response.json.then`, ... */
  readonly invoker: string;
  readonly invokerType: string;
  readonly durationMs: number;
  /** Style and layout the script forced while it ran. */
  readonly forcedMs: number;
}

/** A long animation frame: when it started, how long it ran and blocked input, its style and layout, its scripts. */
export interface LongFrame {
  readonly start: number;
  readonly duration: number;
  readonly blocking: number;
  readonly styleAndLayoutMs: number;
  readonly scripts: readonly FrameScript[];
}

/** An event timing entry at or above 16 ms, with the times that split its duration into phases. */
export interface SlowEvent {
  /** The interaction it belongs to; 0 for an event outside one (a mousemove, a scroll). */
  readonly interaction: number;
  readonly name: string;
  /** The element it was dispatched to, as `tag[data-testid=...]`, `tag[aria-label=...]` or `tag[role=...]`. */
  readonly target: string;
  readonly start: number;
  readonly processingStart: number;
  readonly processingEnd: number;
  readonly duration: number;
}

/**
 * What the page itself saw while recording: frame stamps, long animation frames (null on an engine without the
 * long-animation-frame entry, so "unsupported" never reads as "none") and slow events.
 */
export interface ProbeRecord {
  readonly frames: readonly number[];
  readonly longFrames: readonly LongFrame[] | null;
  readonly events: readonly SlowEvent[];
}

/** A LoAF script as the page hands it over: its source still unnamed (the init script cannot import `scriptSource`). */
interface RawScript extends Omit<FrameScript, "source"> {
  readonly url: string;
  readonly fn: string;
  readonly at: number;
}
interface RawFrame extends Omit<LongFrame, "scripts"> {
  readonly scripts: readonly RawScript[];
}
interface RawRecord extends Omit<ProbeRecord, "longFrames"> {
  readonly longFrames: readonly RawFrame[] | null;
}

interface Probe {
  recording: boolean;
  start(): void;
  frames: number[];
  longFrames: RawFrame[] | null;
  events: SlowEvent[];
}

/**
 * Adds the in-page probe before any of the app's scripts run: every animation frame's stamp while recording, every long
 * animation frame with the scripts it ran (where the engine has the entry), and every event timing entry at or above
 * 16 ms (INP) with its phase times and target. It runs no frame callback while not recording, so the page is left idle
 * between measurements.
 */
export async function addProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const hasLoaf = PerformanceObserver.supportedEntryTypes.includes("long-animation-frame");
    let ticking = false;
    const tick = (stamp: number): void => {
      if (!probe.recording) {
        ticking = false;
        return;
      }
      probe.frames.push(stamp);
      requestAnimationFrame(tick);
    };
    const probe: Probe = {
      recording: false,
      start: () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(tick);
      },
      frames: [],
      longFrames: hasLoaf ? [] : null,
      events: [],
    };
    Object.assign(window, { perfProbe: probe });
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- the page sees only this function's own body
    const num = (entry: object, key: string): number => Number(Reflect.get(entry, key) ?? 0);
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- as above
    const text = (entry: object, key: string): string => String(Reflect.get(entry, key) ?? "");
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- as above
    const describe = (node: unknown): string => {
      if (!(node instanceof Element)) return "(detached)";
      for (const name of ["data-testid", "aria-label", "role"]) {
        const value = node.getAttribute(name);
        if (value !== null && value !== "") return `${node.localName}[${name}=${value}]`;
      }
      return node.localName;
    };
    if (hasLoaf) {
      new PerformanceObserver((list) => {
        if (!probe.recording) return;
        for (const entry of list.getEntries()) {
          const layoutStart = num(entry, "styleAndLayoutStart");
          const scripts: unknown = Reflect.get(entry, "scripts");
          probe.longFrames?.push({
            start: entry.startTime,
            duration: entry.duration,
            blocking: num(entry, "blockingDuration"),
            styleAndLayoutMs: layoutStart > 0 ? entry.startTime + entry.duration - layoutStart : 0,
            scripts: (Array.isArray(scripts) ? scripts : []).map((script: object) => ({
              url: text(script, "sourceURL"),
              fn: text(script, "sourceFunctionName"),
              at: Number(Reflect.get(script, "sourceCharPosition") ?? -1),
              invoker: text(script, "invoker"),
              invokerType: text(script, "invokerType"),
              durationMs: num(script, "duration"),
              forcedMs: num(script, "forcedStyleAndLayoutDuration"),
            })),
          });
        }
      }).observe({ type: "long-animation-frame" });
    }
    if (PerformanceObserver.supportedEntryTypes.includes("event")) {
      new PerformanceObserver((list) => {
        if (!probe.recording) return;
        for (const entry of list.getEntries())
          probe.events.push({
            interaction: num(entry, "interactionId"),
            name: entry.name,
            target: describe(Reflect.get(entry, "target")),
            start: entry.startTime,
            processingStart: num(entry, "processingStart"),
            processingEnd: num(entry, "processingEnd"),
            duration: entry.duration,
          });
      }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    }
  });
}

/** Starts recording (clearing what was there) or stops it; either way returns what was recorded until now. */
export async function recording(page: Page, on: boolean): Promise<ProbeRecord> {
  const raw = await page.evaluate((value): RawRecord => {
    const probe = Reflect.get(window, "perfProbe") as Probe;
    if (value) {
      probe.frames.length = 0;
      if (probe.longFrames !== null) probe.longFrames.length = 0;
      probe.events.length = 0;
    }
    probe.recording = value;
    if (value) probe.start();
    return {
      frames: [...probe.frames],
      longFrames: probe.longFrames === null ? null : [...probe.longFrames],
      events: [...probe.events],
    };
  }, on);
  return {
    ...raw,
    longFrames:
      raw.longFrames?.map(({ start, duration, blocking, styleAndLayoutMs, scripts }) => ({
        start,
        duration,
        blocking,
        styleAndLayoutMs,
        scripts: scripts.map((script) => ({
          source: scriptSource(script.url, script.fn, script.at),
          invoker: script.invoker,
          invokerType: script.invokerType,
          durationMs: script.durationMs,
          forcedMs: script.forcedMs,
        })),
      })) ?? null,
  };
}

/** Lets the page paint once more, so the frames the action caused are all in the record. */
export const nextPaint = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      }),
  );
