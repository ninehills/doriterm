import type { DirectTransport } from "@doriface/protocol";
import type { ByteLink, Unsubscribe } from "../link.ts";
import { CloseCode } from "../wire/close-codes.ts";
import { type DirectCandidate, rankCandidates } from "./endpoint-classifier.ts";
import { type OpenDirectSocket, probeDirectCandidate, type ProbeResult } from "./path-prober.ts";

const RESUME_REFUSED = 4413;

function errorCloseCode(error: unknown): number | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  return typeof error.code === "number" ? error.code : undefined;
}

function isTerminalCloseCode(code: number | undefined): boolean {
  return (
    code === CloseCode.CryptoFailure ||
    code === CloseCode.UnknownDevice ||
    code === CloseCode.RelayAuthFailed ||
    code === RESUME_REFUSED
  );
}

export interface PathChangeEvent {
  readonly path: "relay" | "direct";
  readonly transport: DirectTransport;
  readonly url?: string;
  readonly rttMs?: number;
}

export interface MultipathPolicy {
  readonly initialProbeDelayMs: number;
  readonly backoffMs: readonly number[];
  readonly pingCount: number;
  readonly pingIntervalMs: number;
  readonly probeTimeoutMs: number;
  readonly switchTimeoutMs: number;
  readonly rttAdvantageMs: number;
  readonly fastDirectRttMs: number;
}

export interface MultipathSession {
  readonly closed: boolean;
  readonly detached: boolean;
  switchLink(newLink: ByteLink, timeoutMs: number): Promise<void>;
  resume(link: ByteLink, timeoutMs?: number): Promise<void>;
  abandon?(reason: Error): void;
  onDetached(listener: (reason: Error) => void): Unsubscribe;
  onClose(listener: (error: Error | undefined) => void): Unsubscribe;
}

export interface MultipathControllerOptions {
  readonly session: MultipathSession;
  readonly policy: MultipathPolicy;
  readonly openDirect: OpenDirectSocket;
  readonly openRelay: (signal: AbortSignal) => Promise<ByteLink>;
  readonly onPathChange?: (event: PathChangeEvent) => void;
  readonly onError?: (error: Error) => void;
  readonly initialCandidates?: readonly DirectCandidate[];
  readonly initialRelayRttMs?: number;
  readonly initialPath?: PathChangeEvent;
  readonly keepaliveIntervalMs?: number;
}

function sameCandidates(a: readonly DirectCandidate[], b: readonly DirectCandidate[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.url !== right.url ||
      left.kind !== right.kind ||
      left.advertised !== right.advertised
    ) {
      return false;
    }
  }
  return true;
}

export class MultipathController {
  readonly #session: MultipathSession;
  readonly #policy: MultipathPolicy;
  readonly #openDirect: OpenDirectSocket;
  readonly #openRelay: (signal: AbortSignal) => Promise<ByteLink>;
  readonly #onPathChange: ((event: PathChangeEvent) => void) | undefined;
  readonly #onError: ((error: Error) => void) | undefined;
  readonly #keepaliveIntervalMs: number | undefined;
  readonly #unsubDetached: Unsubscribe;
  readonly #unsubClose: Unsubscribe;

  #candidates: DirectCandidate[] = [];
  #current: PathChangeEvent;
  #relayRttMs: number | undefined;
  #backoffIndex = 0;
  #probeTimer: ReturnType<typeof setTimeout> | undefined;
  #recoverTimer: ReturnType<typeof setTimeout> | undefined;
  #probeAbort: AbortController | undefined;
  #recoverAbort: AbortController | undefined;
  #probing = false;
  #reprobeRequested = false;
  #recovering = false;
  #stopped = false;

  constructor(options: MultipathControllerOptions) {
    this.#session = options.session;
    this.#policy = options.policy;
    this.#openDirect = options.openDirect;
    this.#openRelay = options.openRelay;
    this.#onPathChange = options.onPathChange;
    this.#onError = options.onError;
    this.#keepaliveIntervalMs = options.keepaliveIntervalMs;
    this.#relayRttMs = options.initialRelayRttMs;
    this.#current = options.initialPath ?? { path: "relay", transport: "relay" };
    this.#candidates = rankCandidates(options.initialCandidates ?? []);
    this.#unsubDetached = this.#session.onDetached((reason) => this.#handleDetached(reason));
    this.#unsubClose = this.#session.onClose(() => this.stop());

    if (!this.#session.closed && this.#current.path === "relay" && this.#candidates.length > 0) {
      this.#scheduleProbe(this.#policy.initialProbeDelayMs);
    }
  }

  currentPath(): PathChangeEvent {
    return this.#current;
  }

  setRelayRtt(rttMs: number | undefined): void {
    this.#relayRttMs = rttMs !== undefined && Number.isFinite(rttMs) && rttMs >= 0 ? rttMs : undefined;
  }

  updateCandidates(candidates: readonly DirectCandidate[]): void {
    if (this.#stopped) return;
    const ranked = rankCandidates(candidates);
    const changed = !sameCandidates(this.#candidates, ranked);
    this.#candidates = ranked;
    if (ranked.length === 0) {
      this.#clearProbeTimer();
      return;
    }
    if (!changed || this.#current.path !== "relay") return;
    this.#backoffIndex = 0;
    if (this.#probing) {
      this.#reprobeRequested = true;
      return;
    }
    this.#scheduleProbe(this.#policy.initialProbeDelayMs);
  }

  triggerProbe(): void {
    if (this.#stopped || this.#current.path !== "relay" || this.#candidates.length === 0) return;
    this.#backoffIndex = 0;
    this.#clearProbeTimer();
    if (this.#probing) {
      this.#reprobeRequested = true;
      return;
    }
    void this.#runProbeRound();
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#clearProbeTimer();
    this.#clearRecoverTimer();
    this.#probeAbort?.abort();
    this.#probeAbort = undefined;
    this.#recoverAbort?.abort();
    this.#recoverAbort = undefined;
    this.#unsubDetached();
    this.#unsubClose();
  }

  #clearProbeTimer(): void {
    if (this.#probeTimer === undefined) return;
    clearTimeout(this.#probeTimer);
    this.#probeTimer = undefined;
  }

  #clearRecoverTimer(): void {
    if (this.#recoverTimer === undefined) return;
    clearTimeout(this.#recoverTimer);
    this.#recoverTimer = undefined;
  }

  #scheduleProbe(delayMs: number): void {
    if (this.#stopped || this.#current.path !== "relay" || this.#candidates.length === 0) return;
    this.#clearProbeTimer();
    this.#probeTimer = setTimeout(
      () => {
        this.#probeTimer = undefined;
        void this.#runProbeRound();
      },
      Math.max(0, delayMs),
    );
  }

  #shouldSwitch(directRttMs: number): boolean {
    const relayRtt = this.#relayRttMs;
    if (relayRtt === undefined) return true;
    return directRttMs <= this.#policy.fastDirectRttMs || directRttMs <= relayRtt - this.#policy.rttAdvantageMs;
  }

  async #probeBestCandidate(
    candidates: readonly DirectCandidate[],
    signal: AbortSignal,
  ): Promise<ProbeResult | undefined> {
    if (candidates.length === 0 || signal.aborted) return undefined;
    const roundAbort = new AbortController();
    const onParentAbort = (): void => roundAbort.abort();
    signal.addEventListener("abort", onParentAbort, { once: true });

    let winner: ProbeResult | undefined;
    let remaining = candidates.length;
    const { promise, resolve } = Promise.withResolvers<ProbeResult | undefined>();

    const finish = (result: ProbeResult | undefined): void => {
      signal.removeEventListener("abort", onParentAbort);
      resolve(result);
    };

    const runOne = async (candidate: DirectCandidate): Promise<void> => {
      const result = await probeDirectCandidate({
        candidate,
        openDirect: this.#openDirect,
        pingCount: this.#policy.pingCount,
        pingIntervalMs: this.#policy.pingIntervalMs,
        timeoutMs: this.#policy.probeTimeoutMs,
        ...(this.#keepaliveIntervalMs === undefined ? {} : { keepaliveIntervalMs: this.#keepaliveIntervalMs }),
        signal: roundAbort.signal,
      }).catch(() => undefined);
      remaining -= 1;
      if (result !== undefined) {
        if (winner === undefined && !signal.aborted && !this.#stopped && this.#shouldSwitch(result.rttMs)) {
          winner = result;
          roundAbort.abort();
          finish(result);
          return;
        }
        result.link.close();
      }
      if (remaining === 0 && winner === undefined) finish(undefined);
    };

    for (const candidate of candidates) void runOne(candidate);

    return promise;
  }

  async #runProbeRound(): Promise<void> {
    if (
      this.#stopped ||
      this.#probing ||
      this.#recovering ||
      this.#current.path !== "relay" ||
      this.#session.closed ||
      this.#session.detached ||
      this.#candidates.length === 0
    ) {
      return;
    }
    this.#probing = true;
    this.#reprobeRequested = false;
    const abort = new AbortController();
    this.#probeAbort = abort;
    let switched = false;
    try {
      const winner = await this.#probeBestCandidate([...this.#candidates], abort.signal);
      if (winner === undefined) return;
      if (this.#stopped || this.#current.path !== "relay" || this.#session.closed || this.#session.detached) {
        winner.link.close();
        return;
      }
      try {
        await this.#session.switchLink(winner.link, this.#policy.switchTimeoutMs);
        switched = true;
        this.#backoffIndex = 0;
        this.#clearProbeTimer();
        this.#setPath({
          path: "direct",
          transport: winner.kind,
          url: winner.url,
          rttMs: winner.rttMs,
        });
      } catch (error) {
        this.#onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      this.#probing = false;
      this.#probeAbort = undefined;
      if (!switched && !this.#stopped && this.#current.path === "relay" && !this.#session.closed) {
        if (this.#reprobeRequested) {
          this.#reprobeRequested = false;
          this.#scheduleProbe(0);
        } else {
          const delay = this.#policy.backoffMs[this.#backoffIndex] ?? this.#policy.backoffMs.at(-1);
          if (delay !== undefined) {
            if (this.#backoffIndex < this.#policy.backoffMs.length - 1) this.#backoffIndex += 1;
            this.#scheduleProbe(delay);
          }
        }
      }
    }
  }

  #handleDetached(reason: Error): void {
    if (this.#stopped || this.#session.closed) return;
    if (this.#current.path !== "direct") return;
    if (isTerminalCloseCode(errorCloseCode(reason))) {
      this.#clearProbeTimer();
      this.#probeAbort?.abort();
      this.#session.abandon?.(reason);
      return;
    }
    if (this.#recovering) return;
    this.#clearProbeTimer();
    this.#probeAbort?.abort();
    void this.#recoverToRelay();
  }

  async #recoverToRelay(): Promise<void> {
    if (this.#stopped || this.#recovering || this.#session.closed || !this.#session.detached) return;
    this.#recovering = true;
    const abort = new AbortController();
    this.#recoverAbort = abort;
    let recovered = false;
    try {
      const relayLink = await this.#openRelay(abort.signal);
      if (this.#stopped || this.#session.closed || !this.#session.detached) {
        relayLink.close();
        return;
      }
      await this.#session.resume(relayLink, this.#policy.switchTimeoutMs);
      recovered = true;
      this.#backoffIndex = 0;
      this.#setPath({
        path: "relay",
        transport: "relay",
        ...(this.#relayRttMs === undefined ? {} : { rttMs: this.#relayRttMs }),
      });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.#onError?.(failure);
      if (isTerminalCloseCode(errorCloseCode(error))) {
        this.#session.abandon?.(failure);
      }
    } finally {
      this.#recovering = false;
      this.#recoverAbort = undefined;
      if (recovered && !this.#stopped && !this.#session.closed && this.#candidates.length > 0) {
        this.#scheduleProbe(this.#policy.initialProbeDelayMs);
      } else if (!recovered && !this.#stopped && !this.#session.closed && this.#session.detached) {
        const retryMs = this.#policy.backoffMs[0] ?? this.#policy.initialProbeDelayMs;
        this.#clearRecoverTimer();
        this.#recoverTimer = setTimeout(
          () => {
            this.#recoverTimer = undefined;
            void this.#recoverToRelay();
          },
          Math.max(0, retryMs),
        );
      }
    }
  }

  #setPath(next: PathChangeEvent): void {
    this.#current = next;
    this.#onPathChange?.(next);
  }
}
