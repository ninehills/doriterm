import type { PairSlotLimits } from "../config.ts";

export interface PairSlotRegistration {
  readonly hostId: string;
  readonly noiseStaticPub: string;
  readonly signPub: string;
  readonly expiresAt?: number | undefined;
  readonly slotSig?: string | undefined;
  readonly registeredAt: number;
}

export interface PairSlotLookupBody {
  readonly hostId: string;
  readonly noiseStaticPub: string;
  readonly signPub: string;
  readonly expiresAt?: number | undefined;
  readonly slotSig?: string | undefined;
}

export type PairSlotLookupOutcome =
  | { readonly status: 200; readonly body: PairSlotLookupBody }
  | { readonly status: 404 }
  | { readonly status: 429 };

export type PairSlotAdmitOutcome = "ok" | "unknown" | "rate_limited";

export interface PairSlotSnapshot {
  readonly registration: PairSlotRegistration | undefined;
  readonly lookupTimes: readonly number[];
  readonly lookupBySource: Readonly<Record<string, readonly number[]>>;
  readonly answeredSessionTimes: readonly number[];
  readonly openedSessionBySource: Readonly<Record<string, readonly number[]>>;
}

function pruneTimes(times: number[], cutoff: number): void {
  let keepFrom = 0;
  while (keepFrom < times.length && (times[keepFrom] ?? 0) <= cutoff) keepFrom += 1;
  if (keepFrom > 0) times.splice(0, keepFrom);
}

function pruneSourceMap(map: Map<string, number[]>, cutoff: number): void {
  for (const [source, times] of map) {
    pruneTimes(times, cutoff);
    if (times.length === 0) map.delete(source);
  }
}

export class PairSlotEngine {
  readonly #limits: PairSlotLimits;
  #registration: PairSlotRegistration | undefined;
  readonly #lookupTimes: number[] = [];
  readonly #lookupBySource = new Map<string, number[]>();
  readonly #answeredSessionTimes: number[] = [];
  readonly #openedSessionBySource = new Map<string, number[]>();

  constructor(limits: PairSlotLimits, snapshot?: PairSlotSnapshot) {
    this.#limits = limits;
    if (snapshot === undefined) return;
    this.#registration = snapshot.registration;
    this.#lookupTimes.push(...snapshot.lookupTimes);
    for (const [source, times] of Object.entries(snapshot.lookupBySource)) {
      this.#lookupBySource.set(source, [...times]);
    }
    this.#answeredSessionTimes.push(...snapshot.answeredSessionTimes);
    for (const [source, times] of Object.entries(snapshot.openedSessionBySource)) {
      this.#openedSessionBySource.set(source, [...times]);
    }
  }

  snapshot(): PairSlotSnapshot {
    return {
      registration: this.#registration,
      lookupTimes: [...this.#lookupTimes],
      lookupBySource: Object.fromEntries([...this.#lookupBySource.entries()].map(([k, v]) => [k, [...v]])),
      answeredSessionTimes: [...this.#answeredSessionTimes],
      openedSessionBySource: Object.fromEntries(
        [...this.#openedSessionBySource.entries()].map(([k, v]) => [k, [...v]]),
      ),
    };
  }

  #activeRegistration(nowMs: number): PairSlotRegistration | undefined {
    const reg = this.#registration;
    if (reg === undefined) return undefined;
    if (nowMs - reg.registeredAt >= this.#limits.ttlMs) {
      this.#registration = undefined;
      return undefined;
    }
    return reg;
  }

  register(registration: Omit<PairSlotRegistration, "registeredAt">, nowMs: number): "registered" | "taken" {
    const existing = this.#activeRegistration(nowMs);
    if (existing !== undefined && existing.hostId !== registration.hostId) return "taken";
    if (existing === undefined) {
      this.#lookupTimes.length = 0;
      this.#lookupBySource.clear();
      this.#answeredSessionTimes.length = 0;
      this.#openedSessionBySource.clear();
    }
    this.#registration = { ...registration, registeredAt: nowMs };
    return "registered";
  }

  release(hostId: string): boolean {
    if (this.#registration === undefined || this.#registration.hostId !== hostId) return false;
    this.#registration = undefined;
    return true;
  }

  lookup(sourceKey: string, nowMs: number): PairSlotLookupOutcome {
    const reg = this.#activeRegistration(nowMs);
    if (reg === undefined) return { status: 404 };

    const cutoff = nowMs - this.#limits.ttlMs;
    pruneTimes(this.#lookupTimes, cutoff);
    pruneSourceMap(this.#lookupBySource, cutoff);

    const sourceTimes = this.#lookupBySource.get(sourceKey) ?? [];
    if (this.#lookupTimes.length >= this.#limits.maxLookups || sourceTimes.length >= this.#limits.maxLookupsPerSource) {
      return { status: 429 };
    }

    this.#lookupTimes.push(nowMs);
    sourceTimes.push(nowMs);
    this.#lookupBySource.set(sourceKey, sourceTimes);

    const body: PairSlotLookupBody =
      reg.expiresAt !== undefined && reg.slotSig !== undefined
        ? {
            hostId: reg.hostId,
            noiseStaticPub: reg.noiseStaticPub,
            signPub: reg.signPub,
            expiresAt: reg.expiresAt,
            slotSig: reg.slotSig,
          }
        : {
            hostId: reg.hostId,
            noiseStaticPub: reg.noiseStaticPub,
            signPub: reg.signPub,
          };
    return { status: 200, body };
  }

  admitSession(hostId: string, sourceKey: string, nowMs: number): PairSlotAdmitOutcome {
    const reg = this.#activeRegistration(nowMs);
    if (reg === undefined || reg.hostId !== hostId) return "unknown";

    const cutoff = nowMs - this.#limits.ttlMs;
    pruneTimes(this.#answeredSessionTimes, cutoff);
    pruneSourceMap(this.#openedSessionBySource, cutoff);

    const sourceTimes = this.#openedSessionBySource.get(sourceKey) ?? [];
    if (
      this.#answeredSessionTimes.length >= this.#limits.maxSessions ||
      sourceTimes.length >= this.#limits.maxSessionsPerSource
    ) {
      return "rate_limited";
    }

    sourceTimes.push(nowMs);
    this.#openedSessionBySource.set(sourceKey, sourceTimes);
    return "ok";
  }

  recordAnswered(nowMs: number): void {
    const cutoff = nowMs - this.#limits.ttlMs;
    pruneTimes(this.#answeredSessionTimes, cutoff);
    this.#answeredSessionTimes.push(nowMs);
  }
}
