interface WindowEntry {
  window: number;
  count: number;
}

/** Wall-clock-aligned fixed-window rate limiter matching Cloudflare `ratelimits` semantics. */
export class FixedWindowLimiter {
  readonly #limit: number;
  readonly #periodMs: number;
  readonly #entries = new Map<string, WindowEntry>();
  #lastPrunedWindow = -1;

  constructor(limit: number, periodMs: number) {
    this.#limit = limit;
    this.#periodMs = periodMs;
  }

  consume(key: string, nowMs: number): boolean {
    const currentWindow = Math.floor(nowMs / this.#periodMs);
    if (currentWindow > this.#lastPrunedWindow && this.#entries.size > 256) {
      this.#prune(currentWindow);
    }
    const existing = this.#entries.get(key);
    if (existing === undefined || existing.window !== currentWindow) {
      this.#entries.set(key, { window: currentWindow, count: 1 });
      return this.#limit >= 1;
    }
    if (existing.count >= this.#limit) return false;
    existing.count += 1;
    return true;
  }

  #prune(currentWindow: number): void {
    this.#lastPrunedWindow = currentWindow;
    for (const [key, entry] of this.#entries) {
      if (entry.window < currentWindow) this.#entries.delete(key);
    }
  }
}

export class DualWindowLimiter {
  readonly #short: FixedWindowLimiter;
  readonly #long: FixedWindowLimiter;

  constructor(shortLimit: number, shortPeriodMs: number, longLimit: number, longPeriodMs: number) {
    this.#short = new FixedWindowLimiter(shortLimit, shortPeriodMs);
    this.#long = new FixedWindowLimiter(longLimit, longPeriodMs);
  }

  consume(key: string, nowMs: number): boolean {
    // Check both windows before committing would be ideal; order short first so bursts fail fast,
    // and both counters advance cleanly on admitted requests.
    if (!this.#short.consume(key, nowMs)) return false;
    return this.#long.consume(key, nowMs);
  }
}
