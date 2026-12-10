import {
  AUTH_ANSWER_BYTES,
  authMessage,
  base32,
  CHALLENGE_BYTES,
  CloseCode,
  decodeBatch,
  decodeMux,
  decodePairSlotRequest,
  encodeClose,
  encodeCredit,
  encodeCreditText,
  encodeData,
  encodeOpen,
  encodePairSlotAck,
  encodeRestoreOpen,
  MUX_HEADER_BYTES,
  MuxError,
  type MuxFrame,
  MuxType,
  PairSlotAckStatus,
  parseAck,
  PING,
  PONG,
  sendableCloseCode,
  SIGN_PUB_BYTES,
  slotOf,
  toBase64Url,
  type TrafficClass,
} from "@doriface/relay-client/wire";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { RoomLimits } from "../config.ts";
import type { PairSlotAdmitOutcome } from "./pair-slot.ts";
import { encodePassFrame } from "./pass-authority.ts";

const REASON_AUTH_FAILED = "relay auth failed";
const REASON_UPLINK_REPLACED = "uplink replaced";
const REASON_CLOSED_BY_HOST = "closed by host";
const REASON_HOST_FULL = "too many sessions for this host";
const REASON_PENDING_FULL = "too many pending sessions";

export interface SocketPort {
  readonly id: string;
  sendBinary(data: Uint8Array): void;
  sendText(text: string): void;
  close(code: number, reason: string): void;
}

export interface HostConnectMeta {
  readonly relayOrigin: string;
  readonly credit: boolean;
  readonly passOptIn: boolean;
  readonly batch: boolean;
  readonly traffic: TrafficClass | undefined;
}

export interface ClientConnectMeta {
  readonly sourceKey: string;
  readonly pairSlot: string | undefined;
  readonly restore: boolean;
  readonly credit: boolean;
  readonly proverHostId: string | undefined;
  readonly traffic: TrafficClass | undefined;
}

export interface SlotRegistryPort {
  registerSlot(
    slot: string,
    record: {
      readonly hostId: string;
      readonly noiseStaticPub: string;
      readonly signPub: string;
      readonly expiresAt?: number | undefined;
      readonly slotSig?: string | undefined;
    },
    nowMs: number,
  ): Promise<"registered" | "taken">;
  releaseSlot(slot: string, hostId: string): Promise<void>;
  admitPairSession(slot: string, hostId: string, sourceKey: string, nowMs: number): Promise<PairSlotAdmitOutcome>;
  recordPairAnswered(slot: string, nowMs: number): Promise<void>;
}

export interface PassIssuerPort {
  readonly enabled: boolean;
  readonly keysUnavailable: boolean;
  issuePass(signPub: Uint8Array, relayOrigin: string, nowMs: number): Promise<Uint8Array | undefined>;
}

export interface CountsPort {
  recordHost(hostId: string, traffic: TrafficClass | undefined, nowMs: number): Promise<void>;
  recordReached(hostId: string, traffic: TrafficClass | undefined, nowMs: number): Promise<void>;
  recordDevice(sourceKey: string, traffic: TrafficClass | undefined, nowMs: number): Promise<void>;
  recordMeshPair(
    proverHostId: string,
    targetHostId: string,
    traffic: TrafficClass | undefined,
    nowMs: number,
  ): Promise<void>;
  recordBytes(traffic: TrafficClass | undefined, toHost: number, toClient: number, nowMs: number): Promise<void>;
}

export interface RoomStateStore {
  getRegisteredSlot(): Promise<string | undefined>;
  setRegisteredSlot(slot: string | undefined): Promise<void>;
}

export interface RoomEngineDeps {
  readonly hostId: string;
  readonly limits: RoomLimits;
  readonly countsSync: boolean;
  readonly slots: SlotRegistryPort;
  readonly passes: PassIssuerPort;
  readonly counts: CountsPort;
  readonly stateStore?: RoomStateStore | undefined;
  readonly onSchedule?: ((deadlineMs: number | undefined) => void) | undefined;
  readonly now: () => number;
}

interface InFlightDataFrame {
  readonly sessionId: number;
  readonly bytes: number;
  readonly endOffset: number;
}

interface UplinkState {
  readonly socket: SocketPort;
  readonly meta: HostConnectMeta;
  readonly challenge: Uint8Array;
  readonly connectedAt: number;
  phase: "challenging" | "verifying" | "authenticated" | "closed";
  lastPingAt: number;
  sentBytes: number;
  ackedBytes: number;
  readonly inFlightData: InFlightDataFrame[];
  signPub: Uint8Array | undefined;
  passServed: boolean;
  lastPassSentAt: number | undefined;
  chain: Promise<void>;
}

interface SessionState {
  readonly id: number;
  readonly socket: SocketPort;
  readonly meta: ClientConnectMeta;
  readonly createdAt: number;
  lastPingAt: number;
  active: boolean;
  sentToClient: number;
  clientAcked: number;
  forwardedToHost: number;
  hostCreditedTotal: number;
  pendingCreditToClient: number;
  pendingCreditToHost: number;
  unackedOnUplink: number;
  chain: Promise<void>;
}

interface HeldClientState {
  readonly socket: SocketPort;
  readonly meta: ClientConnectMeta;
  readonly createdAt: number;
  lastPingAt: number;
  readonly watchingUplinks: Set<string>;
  readonly holdDeadline: number | undefined;
  readonly buffered: Uint8Array[];
  bufferedBytes: number;
  closed: boolean;
}

function hostIdFromPub(signPub: Uint8Array): string {
  return base32(sha256(signPub).subarray(0, 16));
}

function runSequentially<T>(items: readonly T[], task: (item: T) => Promise<void>): Promise<void> {
  return items.reduce<Promise<void>>((prev, item) => prev.then(() => task(item)), Promise.resolve());
}

export class RoomEngine {
  readonly #hostId: string;
  readonly #limits: RoomLimits;
  readonly #countsSync: boolean;
  readonly #slots: SlotRegistryPort;
  readonly #passes: PassIssuerPort;
  readonly #counts: CountsPort;
  readonly #stateStore: RoomStateStore | undefined;
  readonly #onSchedule: ((deadlineMs: number | undefined) => void) | undefined;
  readonly #now: () => number;

  readonly #pendingUplinks = new Map<string, UplinkState>();
  #activeUplink: UplinkState | undefined;
  #lastAuthUplinkClosedAt: number | undefined;

  readonly #heldClients = new Map<string, HeldClientState>();
  readonly #sessionsById = new Map<number, SessionState>();
  readonly #sessionsBySocket = new Map<string, SessionState>();
  readonly #clientQueues = new Map<string, Promise<void>>();
  readonly #closingClients = new Set<string>();
  #nextSessionId = 1;
  #registeredSlot: string | undefined;
  #slotLoaded = false;

  constructor(deps: RoomEngineDeps) {
    this.#hostId = deps.hostId;
    this.#limits = deps.limits;
    this.#countsSync = deps.countsSync;
    this.#slots = deps.slots;
    this.#passes = deps.passes;
    this.#counts = deps.counts;
    this.#stateStore = deps.stateStore;
    this.#onSchedule = deps.onSchedule;
    this.#now = deps.now;
  }

  get hasActivity(): boolean {
    return (
      this.#activeUplink !== undefined ||
      this.#pendingUplinks.size > 0 ||
      this.#heldClients.size > 0 ||
      this.#sessionsById.size > 0
    );
  }

  canAcceptOrHoldClient(nowMs = this.#now()): boolean {
    if (this.#activeUplink !== undefined || this.#pendingUplinks.size > 0) return true;
    return (
      this.#lastAuthUplinkClosedAt !== undefined && nowMs - this.#lastAuthUplinkClosedAt < this.#limits.holdWindowMs
    );
  }

  acceptHost(socket: SocketPort, meta: HostConnectMeta): void {
    const nowMs = this.#now();
    const challenge = crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTES));
    const uplink: UplinkState = {
      socket,
      meta,
      challenge,
      connectedAt: nowMs,
      phase: "challenging",
      lastPingAt: nowMs,
      sentBytes: CHALLENGE_BYTES,
      ackedBytes: 0,
      inFlightData: [],
      signPub: undefined,
      passServed: false,
      lastPassSentAt: undefined,
      chain: Promise.resolve(),
    };
    this.#pendingUplinks.set(socket.id, uplink);
    socket.sendBinary(challenge);
    this.#notifySchedule();
  }

  acceptClient(socket: SocketPort, meta: ClientConnectMeta): Promise<void> {
    return this.#enqueueClient(socket.id, async () => {
      if (this.#closingClients.has(socket.id)) {
        this.#closingClients.delete(socket.id);
        return;
      }
      const nowMs = this.#now();
      if (this.#activeUplink !== undefined) {
        await this.#admitClientToActiveUplink(socket, meta, [], nowMs);
        return;
      }

      const holdDeadline =
        this.#lastAuthUplinkClosedAt !== undefined && nowMs - this.#lastAuthUplinkClosedAt < this.#limits.holdWindowMs
          ? this.#lastAuthUplinkClosedAt + this.#limits.holdWindowMs
          : undefined;
      if (this.#pendingUplinks.size === 0 && holdDeadline === undefined) {
        socket.close(CloseCode.HostOffline, "host offline");
        return;
      }

      const held: HeldClientState = {
        socket,
        meta,
        createdAt: nowMs,
        lastPingAt: nowMs,
        watchingUplinks: new Set(this.#pendingUplinks.keys()),
        holdDeadline,
        buffered: [],
        bufferedBytes: 0,
        closed: false,
      };
      this.#heldClients.set(socket.id, held);
      this.#notifySchedule();
    });
  }

  handleHostMessage(socketId: string, data: string | Uint8Array): Promise<void> {
    const uplink = this.#findUplink(socketId);
    if (uplink === undefined || uplink.phase === "closed") return Promise.resolve();

    if (typeof data === "string" && data === PING) {
      uplink.lastPingAt = this.#now();
      uplink.socket.sendText(PONG);
      this.#notifySchedule();
      return Promise.resolve();
    }

    return this.#enqueueUplink(uplink, async () => {
      if (uplink.phase === "closed") return;
      if (typeof data === "string") {
        this.#handleHostText(uplink, data);
        return;
      }
      if (uplink.phase === "challenging") {
        await this.#verifyUplinkChallenge(uplink, data);
        return;
      }
      if (uplink.phase !== "authenticated") return;
      await this.#handleHostBinary(uplink, data);
    });
  }

  handleClientMessage(socketId: string, data: string | Uint8Array): Promise<void> {
    const held = this.#heldClients.get(socketId);
    if (held !== undefined && typeof data === "string" && data === PING) {
      held.lastPingAt = this.#now();
      held.socket.sendText(PONG);
      this.#notifySchedule();
      return Promise.resolve();
    }

    const active = this.#sessionsBySocket.get(socketId);
    if (active !== undefined && typeof data === "string" && data === PING) {
      active.lastPingAt = this.#now();
      active.socket.sendText(PONG);
      this.#notifySchedule();
      return Promise.resolve();
    }

    return this.#enqueueClient(socketId, async () => {
      const currentHeld = this.#heldClients.get(socketId);
      if (currentHeld !== undefined) {
        this.#handleHeldClientMessage(currentHeld, data);
        return;
      }
      const session = this.#sessionsBySocket.get(socketId);
      if (session === undefined) return;
      if (typeof data === "string") {
        this.#handleClientText(session, data);
        return;
      }
      await this.#handleClientBinary(session, data);
    });
  }

  handleHostClose(socketId: string): void {
    const pending = this.#pendingUplinks.get(socketId);
    if (pending !== undefined) {
      pending.phase = "closed";
      this.#pendingUplinks.delete(socketId);
      this.#onPendingUplinkEnded(socketId, this.#now());
      this.#notifySchedule();
      return;
    }

    if (this.#activeUplink?.socket.id === socketId) {
      const uplink = this.#activeUplink;
      uplink.phase = "closed";
      this.#activeUplink = undefined;
      this.#lastAuthUplinkClosedAt = this.#now();
      this.#closeAllSessions(CloseCode.HostOffline, "host offline");
      this.#notifySchedule();
    }
  }

  handleClientClose(socketId: string, code: number): void {
    const held = this.#heldClients.get(socketId);
    if (held !== undefined) {
      held.closed = true;
      this.#heldClients.delete(socketId);
      this.#notifySchedule();
      return;
    }

    const session = this.#sessionsBySocket.get(socketId);
    if (session !== undefined) {
      this.#removeSession(session);
      const uplink = this.#activeUplink;
      if (uplink !== undefined) {
        const forwardCode = Number.isInteger(code) && code >= 0 && code <= 0xffff ? code : CloseCode.Normal;
        this.#sendControlToUplink(uplink, encodeClose(session.id, forwardCode));
      }
      this.#notifySchedule();
      return;
    }

    if (this.#clientQueues.has(socketId)) {
      this.#closingClients.add(socketId);
      void this.#enqueueClient(socketId, async () => {
        this.#closingClients.delete(socketId);
        const admitted = this.#sessionsBySocket.get(socketId);
        if (admitted === undefined) return;
        this.#removeSession(admitted);
        const uplink = this.#activeUplink;
        if (uplink !== undefined) {
          const forwardCode = Number.isInteger(code) && code >= 0 && code <= 0xffff ? code : CloseCode.Normal;
          this.#sendControlToUplink(uplink, encodeClose(admitted.id, forwardCode));
        }
        this.#notifySchedule();
      });
    }
  }

  tick(nowMs = this.#now()): void {
    for (const uplink of Array.from(this.#pendingUplinks.values())) {
      if (nowMs >= uplink.connectedAt + this.#limits.authTimeoutMs) {
        this.#failPendingUplink(uplink, CloseCode.RelayAuthFailed, REASON_AUTH_FAILED, nowMs);
      }
    }

    for (const held of Array.from(this.#heldClients.values())) {
      if (held.watchingUplinks.size === 0 && held.holdDeadline !== undefined && nowMs >= held.holdDeadline) {
        this.#heldClients.delete(held.socket.id);
        held.closed = true;
        held.socket.close(CloseCode.HostOffline, "host offline");
      } else if (nowMs >= held.lastPingAt + this.#limits.idleTimeoutMs) {
        this.#heldClients.delete(held.socket.id);
        held.closed = true;
        held.socket.close(CloseCode.IdleTimeout, "idle timeout");
      }
    }

    const uplink = this.#activeUplink;
    if (uplink !== undefined && nowMs >= uplink.lastPingAt + this.#limits.idleTimeoutMs) {
      this.#closeActiveUplink(uplink, CloseCode.IdleTimeout, "idle timeout", true);
    }

    for (const session of Array.from(this.#sessionsById.values())) {
      const pendingExpired = !session.active && nowMs >= session.createdAt + this.#limits.pendingTimeoutMs;
      const idleExpired = nowMs >= session.lastPingAt + this.#limits.idleTimeoutMs;
      if (pendingExpired || idleExpired) {
        this.#endSessionWithClose(session, CloseCode.IdleTimeout, pendingExpired ? "pending timeout" : "idle timeout");
      }
    }

    this.#notifySchedule();
  }

  nextDeadline(): number | undefined {
    let earliest: number | undefined;
    const consider = (ts: number): void => {
      if (earliest === undefined || ts < earliest) earliest = ts;
    };

    for (const uplink of this.#pendingUplinks.values()) {
      consider(uplink.connectedAt + this.#limits.authTimeoutMs);
    }
    for (const held of this.#heldClients.values()) {
      if (held.holdDeadline !== undefined) consider(held.holdDeadline);
      consider(held.lastPingAt + this.#limits.idleTimeoutMs);
    }
    if (this.#activeUplink !== undefined) {
      consider(this.#activeUplink.lastPingAt + this.#limits.idleTimeoutMs);
    }
    for (const session of this.#sessionsById.values()) {
      if (!session.active) consider(session.createdAt + this.#limits.pendingTimeoutMs);
      consider(session.lastPingAt + this.#limits.idleTimeoutMs);
    }
    return earliest;
  }

  #findUplink(socketId: string): UplinkState | undefined {
    if (this.#activeUplink?.socket.id === socketId) return this.#activeUplink;
    return this.#pendingUplinks.get(socketId);
  }

  #enqueueUplink(uplink: UplinkState, task: () => Promise<void>): Promise<void> {
    const next = uplink.chain.then(task);
    uplink.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  #enqueueClient(socketId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.#clientQueues.get(socketId) ?? Promise.resolve();
    const next = prev.then(task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.#clientQueues.set(socketId, settled);
    void settled.then(() => {
      if (this.#clientQueues.get(socketId) === settled) this.#clientQueues.delete(socketId);
      return undefined;
    });
    return next;
  }

  #notifySchedule(): void {
    this.#onSchedule?.(this.nextDeadline());
  }

  async #ensureSlotLoaded(): Promise<void> {
    if (this.#slotLoaded) return;
    this.#slotLoaded = true;
    if (this.#stateStore !== undefined) {
      this.#registeredSlot = await this.#stateStore.getRegisteredSlot();
    }
  }

  async #setRegisteredSlot(slot: string | undefined): Promise<void> {
    this.#registeredSlot = slot;
    if (this.#stateStore !== undefined) await this.#stateStore.setRegisteredSlot(slot);
  }

  async #verifyUplinkChallenge(uplink: UplinkState, data: Uint8Array): Promise<void> {
    const nowMs = this.#now();
    if (data.byteLength !== AUTH_ANSWER_BYTES) {
      this.#failPendingUplink(uplink, CloseCode.RelayAuthFailed, REASON_AUTH_FAILED, nowMs);
      return;
    }

    uplink.phase = "verifying";
    const signPub = data.slice(0, SIGN_PUB_BYTES);
    const signature = data.slice(SIGN_PUB_BYTES);
    if (hostIdFromPub(signPub) !== this.#hostId) {
      this.#failPendingUplink(uplink, CloseCode.RelayAuthFailed, REASON_AUTH_FAILED, nowMs);
      return;
    }

    const statement = authMessage(uplink.meta.relayOrigin, this.#hostId, uplink.challenge);
    let valid = false;
    try {
      valid = ed25519.verify(signature, statement, signPub);
    } catch {
      valid = false;
    }
    if (!valid) {
      this.#failPendingUplink(uplink, CloseCode.RelayAuthFailed, REASON_AUTH_FAILED, nowMs);
      return;
    }

    let issuedPass: Uint8Array | undefined;
    if (uplink.meta.passOptIn && this.#passes.enabled) {
      issuedPass = await this.#passes.issuePass(signPub, uplink.meta.relayOrigin, nowMs);
    }
    if (uplink.phase !== "verifying") return;

    this.#pendingUplinks.delete(uplink.socket.id);
    if (this.#activeUplink !== undefined) {
      this.#closeActiveUplink(this.#activeUplink, CloseCode.UplinkReplaced, REASON_UPLINK_REPLACED, false);
    }

    uplink.signPub = signPub;
    uplink.phase = "authenticated";
    this.#activeUplink = uplink;
    this.#lastAuthUplinkClosedAt = undefined;

    await this.#trackCount(this.#counts.recordHost(this.#hostId, uplink.meta.traffic, nowMs));
    if (this.#activeUplink !== uplink) return;

    // Contract v1.6: PASS must be the very first frame after challenge before any OPEN, CREDIT or PAIR_SLOT_ACK.
    if (uplink.meta.passOptIn && this.#passes.enabled) {
      const passFrame = encodePassFrame(nowMs, this.#passes.keysUnavailable ? undefined : issuedPass);
      if (!this.#sendControlToUplink(uplink, passFrame)) return;
      uplink.passServed = true;
      uplink.lastPassSentAt = nowMs;
    }

    const heldList = Array.from(this.#heldClients.values());
    this.#heldClients.clear();
    await runSequentially(heldList, async (held) => {
      if (held.closed || this.#activeUplink !== uplink) return;
      await this.#admitClientToActiveUplink(held.socket, held.meta, held.buffered, this.#now());
    });
    this.#notifySchedule();
  }

  #failPendingUplink(uplink: UplinkState, code: number, reason: string, nowMs: number): void {
    uplink.phase = "closed";
    this.#pendingUplinks.delete(uplink.socket.id);
    uplink.socket.close(code, reason);
    this.#onPendingUplinkEnded(uplink.socket.id, nowMs);
    this.#notifySchedule();
  }

  #onPendingUplinkEnded(uplinkId: string, nowMs: number): void {
    for (const held of Array.from(this.#heldClients.values())) {
      held.watchingUplinks.delete(uplinkId);
      const stillInHoldWindow = held.holdDeadline !== undefined && nowMs < held.holdDeadline;
      if (held.watchingUplinks.size === 0 && !stillInHoldWindow) {
        this.#heldClients.delete(held.socket.id);
        held.closed = true;
        held.socket.close(CloseCode.HostOffline, "host offline");
      }
    }
  }

  #closeActiveUplink(uplink: UplinkState, code: number, reason: string, startHoldWindow: boolean): void {
    if (this.#activeUplink !== uplink) return;
    uplink.phase = "closed";
    this.#activeUplink = undefined;
    if (startHoldWindow) this.#lastAuthUplinkClosedAt = this.#now();
    this.#closeAllSessions(CloseCode.HostOffline, "host offline");
    uplink.socket.close(code, reason);
    this.#notifySchedule();
  }

  #closeAllSessions(code: number, reason: string): void {
    const sessions = [...this.#sessionsById.values()];
    this.#sessionsById.clear();
    this.#sessionsBySocket.clear();
    for (const session of sessions) {
      session.socket.close(code, reason);
    }
  }

  #handleHostText(uplink: UplinkState, text: string): void {
    const acked = parseAck(text);
    if (acked === undefined || acked < uplink.ackedBytes || acked > uplink.sentBytes) {
      if (uplink.phase === "challenging") {
        this.#failPendingUplink(uplink, CloseCode.RelayAuthFailed, REASON_AUTH_FAILED, this.#now());
      } else {
        this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "invalid ack", true);
      }
      return;
    }
    uplink.ackedBytes = acked;
    while (uplink.inFlightData.length > 0) {
      const head = uplink.inFlightData[0];
      if (head === undefined || head.endOffset > acked) break;
      uplink.inFlightData.shift();
      const session = this.#sessionsById.get(head.sessionId);
      if (session !== undefined) {
        session.unackedOnUplink = Math.max(0, session.unackedOnUplink - head.bytes);
      }
    }
  }

  async #handleHostBinary(uplink: UplinkState, data: Uint8Array): Promise<void> {
    if (data.byteLength > this.#limits.maxMessageBytes) {
      this.#closeActiveUplink(uplink, CloseCode.MessageTooBig, "message too big", true);
      return;
    }

    let frames: MuxFrame[];
    try {
      const outer = decodeMux(data);
      if (outer.type !== MuxType.Batch) {
        frames = [outer];
      } else if (!uplink.meta.batch) {
        this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "BATCH not negotiated", true);
        return;
      } else {
        // Atomic BATCH validation: decode every inner frame before executing any.
        frames = decodeBatch(outer.payload).map((inner) => decodeMux(inner));
      }
    } catch (error) {
      if (error instanceof MuxError) {
        this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, error.message, true);
        return;
      }
      throw error;
    }

    await runSequentially(frames, async (frame) => {
      if (this.#activeUplink !== uplink || uplink.phase !== "authenticated") return;
      await this.#handleHostFrame(uplink, frame);
    });
  }

  async #handleHostFrame(uplink: UplinkState, frame: MuxFrame): Promise<void> {
    switch (frame.type) {
      case MuxType.Data:
        await this.#handleHostData(uplink, frame.sessionId, frame.payload);
        return;
      case MuxType.Close:
        this.#handleHostSessionClose(frame.sessionId, frame.code);
        return;
      case MuxType.PairSlot:
        await this.#handleHostPairSlot(uplink, frame.payload);
        return;
      case MuxType.Credit:
        this.#handleHostCredit(uplink, frame.sessionId, frame.bytes);
        return;
      case MuxType.Pass:
        await this.#handleHostPassRequest(uplink, frame.payload);
        return;
      case MuxType.Open:
      case MuxType.PairSlotAck:
      case MuxType.Batch:
        this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "invalid host frame type", true);
        return;
    }
  }

  async #handleHostData(uplink: UplinkState, sessionId: number, payload: Uint8Array): Promise<void> {
    const session = this.#sessionsById.get(sessionId);
    if (session === undefined) return;

    if (!session.active) {
      if (this.#activeSessionCount() >= this.#limits.maxActiveSessions) {
        this.#endSessionWithClose(session, CloseCode.RateLimited, REASON_HOST_FULL);
        return;
      }
      session.active = true;
      if (session.meta.pairSlot !== undefined) {
        await this.#slots.recordPairAnswered(session.meta.pairSlot, this.#now());
      }
    }

    const clientUnacked = session.sentToClient - session.clientAcked;
    if (clientUnacked + payload.byteLength > this.#limits.maxUnackedBytes) {
      this.#endSessionWithClose(session, CloseCode.IdleTimeout, "client backpressure");
      return;
    }

    const traffic = session.meta.traffic ?? uplink.meta.traffic;
    await this.#trackCount(this.#counts.recordBytes(traffic, 0, payload.byteLength, this.#now()));
    if (this.#sessionsById.get(sessionId) !== session) return;

    session.sentToClient += payload.byteLength;
    session.socket.sendBinary(payload);
    this.#notifySchedule();
  }

  #handleHostSessionClose(sessionId: number, code: number): void {
    const session = this.#sessionsById.get(sessionId);
    if (session === undefined) return;
    this.#removeSession(session);
    session.socket.close(sendableCloseCode(code), REASON_CLOSED_BY_HOST);
    this.#notifySchedule();
  }

  async #handleHostPairSlot(uplink: UplinkState, payload: Uint8Array): Promise<void> {
    await this.#ensureSlotLoaded();
    if (this.#activeUplink !== uplink) return;

    if (payload.byteLength === 0) {
      const previous = this.#registeredSlot;
      if (previous === undefined) return;
      await this.#slots.releaseSlot(previous, this.#hostId);
      await this.#setRegisteredSlot(undefined);
      if (this.#activeUplink === uplink) {
        this.#sendControlToUplink(uplink, encodePairSlotAck(previous, PairSlotAckStatus.Registered));
      }
      return;
    }

    const slot = slotOf(payload);
    if (slot === undefined) {
      this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "invalid pair slot", true);
      return;
    }

    const decoded = decodePairSlotRequest(payload);
    if (decoded === undefined) {
      this.#sendControlToUplink(uplink, encodePairSlotAck(slot, PairSlotAckStatus.Malformed));
      return;
    }

    const signPub = uplink.signPub;
    if (signPub === undefined) return;

    const record =
      decoded.signed !== undefined
        ? {
            hostId: this.#hostId,
            noiseStaticPub: toBase64Url(decoded.noiseStaticPub),
            signPub: toBase64Url(signPub),
            expiresAt: decoded.signed.expiresAt,
            slotSig: toBase64Url(decoded.signed.signature),
          }
        : {
            hostId: this.#hostId,
            noiseStaticPub: toBase64Url(decoded.noiseStaticPub),
            signPub: toBase64Url(signPub),
          };

    const result = await this.#slots.registerSlot(slot, record, this.#now());
    if (this.#activeUplink !== uplink) return;

    if (result === "taken") {
      this.#sendControlToUplink(uplink, encodePairSlotAck(slot, PairSlotAckStatus.Taken));
      return;
    }

    const previous = this.#registeredSlot;
    if (previous !== undefined && previous !== slot) {
      await this.#slots.releaseSlot(previous, this.#hostId);
    }
    await this.#setRegisteredSlot(slot);
    if (this.#activeUplink === uplink) {
      this.#sendControlToUplink(uplink, encodePairSlotAck(slot, PairSlotAckStatus.Registered));
    }
  }

  #handleHostCredit(uplink: UplinkState, sessionId: number, bytes: number): void {
    if (!uplink.meta.credit) {
      this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "CREDIT not negotiated", true);
      return;
    }
    const session = this.#sessionsById.get(sessionId);
    if (session === undefined) return;

    if (session.hostCreditedTotal + bytes > session.forwardedToHost) {
      this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "credit exceeds forwarded bytes", true);
      return;
    }

    session.hostCreditedTotal += bytes;
    session.pendingCreditToClient += bytes;
    if (!session.meta.credit) return;

    if (
      session.pendingCreditToClient > 0 &&
      (session.pendingCreditToClient >= this.#limits.creditStepBytes ||
        session.hostCreditedTotal === session.forwardedToHost)
    ) {
      const amount = session.pendingCreditToClient;
      session.pendingCreditToClient = 0;
      session.socket.sendText(encodeCreditText(amount));
    }
  }

  async #handleHostPassRequest(uplink: UplinkState, payload: Uint8Array): Promise<void> {
    if (!uplink.meta.passOptIn || !uplink.passServed || payload.byteLength !== 0) {
      this.#closeActiveUplink(uplink, CloseCode.RelayProtocolError, "invalid PASS request", true);
      return;
    }
    const nowMs = this.#now();
    if (uplink.lastPassSentAt !== undefined && nowMs - uplink.lastPassSentAt < this.#limits.passRequestIntervalMs) {
      return;
    }
    const signPub = uplink.signPub;
    if (signPub === undefined) return;
    const pass = await this.#passes.issuePass(signPub, uplink.meta.relayOrigin, nowMs);
    if (this.#activeUplink !== uplink) return;
    const frame = encodePassFrame(nowMs, this.#passes.keysUnavailable ? undefined : pass);
    if (this.#sendControlToUplink(uplink, frame)) {
      uplink.lastPassSentAt = nowMs;
    }
  }

  async #admitClientToActiveUplink(
    socket: SocketPort,
    meta: ClientConnectMeta,
    buffered: readonly Uint8Array[],
    nowMs: number,
  ): Promise<void> {
    const uplink = this.#activeUplink;
    if (uplink === undefined) {
      socket.close(CloseCode.HostOffline, "host offline");
      return;
    }

    if (meta.pairSlot !== undefined) {
      const verdict = await this.#slots.admitPairSession(meta.pairSlot, this.#hostId, meta.sourceKey, nowMs);
      if (this.#closingClients.has(socket.id)) return;
      if (this.#activeUplink !== uplink) {
        socket.close(CloseCode.HostOffline, "host offline");
        return;
      }
      if (verdict === "unknown") {
        socket.close(CloseCode.PairSlotUnknown, "pair slot unknown");
        return;
      }
      if (verdict === "rate_limited") {
        socket.close(CloseCode.RateLimited, "pairing rate limited");
        return;
      }
    }

    if (this.#pendingSessionCount() >= this.#limits.maxPendingSessions) {
      const victim = this.#pickPendingEvictionVictim();
      if (victim !== undefined) {
        this.#endSessionWithClose(victim, CloseCode.RateLimited, REASON_PENDING_FULL);
      }
    }

    const sessionId = this.#allocateSessionId();
    const session: SessionState = {
      id: sessionId,
      socket,
      meta,
      createdAt: nowMs,
      lastPingAt: nowMs,
      active: false,
      sentToClient: 0,
      clientAcked: 0,
      forwardedToHost: 0,
      hostCreditedTotal: 0,
      pendingCreditToClient: 0,
      pendingCreditToHost: 0,
      unackedOnUplink: 0,
      chain: Promise.resolve(),
    };
    this.#sessionsById.set(sessionId, session);
    this.#sessionsBySocket.set(socket.id, session);

    const openFrame = meta.restore ? encodeRestoreOpen(sessionId) : encodeOpen(sessionId, meta.pairSlot);

    const traffic = meta.traffic ?? uplink.meta.traffic;
    await this.#trackCount(this.#recordAdmissionCounts(meta, traffic, nowMs));
    if (this.#activeUplink !== uplink || this.#sessionsById.get(sessionId) !== session) return;

    if (!this.#sendControlToUplink(uplink, openFrame)) return;

    if (uplink.meta.credit) {
      if (!this.#sendControlToUplink(uplink, encodeCredit(sessionId, 0))) return;
      if (meta.credit) socket.sendText(encodeCreditText(0));
    }

    await runSequentially(buffered, async (chunk) => {
      if (this.#sessionsById.get(sessionId) !== session) return;
      await this.#handleClientBinary(session, chunk);
    });
    this.#notifySchedule();
  }

  async #recordAdmissionCounts(
    meta: ClientConnectMeta,
    traffic: TrafficClass | undefined,
    nowMs: number,
  ): Promise<void> {
    await this.#counts.recordReached(this.#hostId, traffic, nowMs);
    if (meta.proverHostId !== undefined) {
      await this.#counts.recordMeshPair(meta.proverHostId, this.#hostId, traffic, nowMs);
    } else {
      await this.#counts.recordDevice(meta.sourceKey, traffic, nowMs);
    }
  }

  #handleHeldClientMessage(held: HeldClientState, data: string | Uint8Array): void {
    if (typeof data === "string") {
      const acked = parseAck(data);
      if (acked === undefined || acked !== 0) {
        this.#heldClients.delete(held.socket.id);
        held.closed = true;
        held.socket.close(CloseCode.RelayProtocolError, "invalid text message");
      }
      return;
    }
    if (data.byteLength > this.#limits.maxSessionSendBytes) {
      this.#heldClients.delete(held.socket.id);
      held.closed = true;
      held.socket.close(CloseCode.MessageTooBig, "message too big");
      return;
    }
    if (held.bufferedBytes + data.byteLength > this.#limits.maxPendingDataBytes) {
      this.#heldClients.delete(held.socket.id);
      held.closed = true;
      held.socket.close(CloseCode.IdleTimeout, "pending data limit");
      return;
    }
    held.buffered.push(data.slice());
    held.bufferedBytes += data.byteLength;
  }

  #handleClientText(session: SessionState, text: string): void {
    const acked = parseAck(text);
    if (acked === undefined || acked < session.clientAcked || acked > session.sentToClient) {
      this.#endSessionWithClose(session, CloseCode.RelayProtocolError, "invalid ack");
      return;
    }
    const delta = acked - session.clientAcked;
    session.clientAcked = acked;

    const uplink = this.#activeUplink;
    if (uplink === undefined || !uplink.meta.credit || delta === 0) return;

    session.pendingCreditToHost += delta;
    if (session.pendingCreditToHost >= this.#limits.creditStepBytes || session.clientAcked === session.sentToClient) {
      const amount = session.pendingCreditToHost;
      session.pendingCreditToHost = 0;
      this.#sendControlToUplink(uplink, encodeCredit(session.id, amount));
    }
  }

  async #handleClientBinary(session: SessionState, data: Uint8Array): Promise<void> {
    const uplink = this.#activeUplink;
    if (uplink === undefined) {
      this.#removeSession(session);
      session.socket.close(CloseCode.HostOffline, "host offline");
      return;
    }

    if (data.byteLength > this.#limits.maxSessionSendBytes) {
      this.#endSessionWithClose(session, CloseCode.MessageTooBig, "message too big");
      return;
    }

    if (!session.active && session.forwardedToHost + data.byteLength > this.#limits.maxPendingDataBytes) {
      this.#endSessionWithClose(session, CloseCode.IdleTimeout, "pending data limit");
      return;
    }

    if (uplink.meta.credit && session.meta.credit) {
      const uncredited = session.forwardedToHost - session.hostCreditedTotal;
      if (
        uncredited >= this.#limits.creditStepBytes &&
        uncredited + data.byteLength > this.#limits.sessionWindowBytes
      ) {
        this.#endSessionWithClose(session, CloseCode.IdleTimeout, "session credit exceeded");
        return;
      }
    }

    const frameBytes = MUX_HEADER_BYTES + data.byteLength;
    const uplinkUnacked = uplink.sentBytes - uplink.ackedBytes;
    const isLight = session.unackedOnUplink + frameBytes <= this.#limits.lightSessionBytes;
    const otherSessions = Math.max(0, this.#sessionsById.size - 1);
    const windowEdge = isLight
      ? this.#limits.maxUnackedBytes
      : this.#limits.maxUnackedBytes - this.#limits.lightSessionBytes * Math.max(1, otherSessions);

    if (uplinkUnacked + frameBytes > windowEdge) {
      this.#endSessionWithClose(session, CloseCode.IdleTimeout, "uplink backpressure");
      return;
    }

    const traffic = session.meta.traffic ?? uplink.meta.traffic;
    await this.#trackCount(this.#counts.recordBytes(traffic, data.byteLength, 0, this.#now()));
    if (this.#activeUplink !== uplink || this.#sessionsById.get(session.id) !== session) return;

    const frame = encodeData(session.id, data);
    uplink.sentBytes += frameBytes;
    session.forwardedToHost += data.byteLength;
    session.unackedOnUplink += frameBytes;
    uplink.inFlightData.push({ sessionId: session.id, bytes: frameBytes, endOffset: uplink.sentBytes });
    uplink.socket.sendBinary(frame);
  }

  #sendControlToUplink(uplink: UplinkState, frame: Uint8Array): boolean {
    const uplinkUnacked = uplink.sentBytes - uplink.ackedBytes;
    const limit = this.#limits.maxUnackedBytes + this.#limits.controlReserveBytes;
    if (uplinkUnacked + frame.byteLength > limit) {
      this.#closeActiveUplink(uplink, CloseCode.IdleTimeout, "uplink control reserve exceeded", true);
      return false;
    }
    uplink.sentBytes += frame.byteLength;
    uplink.socket.sendBinary(frame);
    return true;
  }

  #endSessionWithClose(session: SessionState, code: number, reason: string): void {
    this.#removeSession(session);
    session.socket.close(code, reason);
    const uplink = this.#activeUplink;
    if (uplink !== undefined) {
      this.#sendControlToUplink(uplink, encodeClose(session.id, code));
    }
    this.#notifySchedule();
  }

  #removeSession(session: SessionState): void {
    this.#sessionsById.delete(session.id);
    this.#sessionsBySocket.delete(session.socket.id);
  }

  #activeSessionCount(): number {
    let count = 0;
    for (const session of this.#sessionsById.values()) {
      if (session.active) count += 1;
    }
    return count;
  }

  #pendingSessionCount(): number {
    let count = 0;
    for (const session of this.#sessionsById.values()) {
      if (!session.active) count += 1;
    }
    return count;
  }

  #pickPendingEvictionVictim(): SessionState | undefined {
    const groups = new Map<string, SessionState[]>();
    for (const session of this.#sessionsById.values()) {
      if (session.active) continue;
      const key = session.meta.proverHostId ?? session.meta.sourceKey;
      const list = groups.get(key) ?? [];
      list.push(session);
      groups.set(key, list);
    }

    let worstList: SessionState[] | undefined;
    for (const list of groups.values()) {
      if (worstList === undefined || list.length > worstList.length) {
        worstList = list;
        continue;
      }
      if (list.length === worstList.length) {
        const listOldest = list[0]?.createdAt ?? Number.MAX_SAFE_INTEGER;
        const worstOldest = worstList[0]?.createdAt ?? Number.MAX_SAFE_INTEGER;
        if (listOldest < worstOldest) worstList = list;
      }
    }
    return worstList?.[0];
  }

  #allocateSessionId(): number {
    for (let tries = 0; tries < 1024; tries++) {
      const id = this.#nextSessionId;
      this.#nextSessionId = id >= 0xffff_fffe ? 1 : id + 1;
      if (!this.#sessionsById.has(id)) return id;
    }
    throw new Error("no free sessionId available");
  }

  async #trackCount(promise: Promise<void>): Promise<void> {
    if (this.#countsSync) {
      await promise;
      return;
    }
    void promise.catch(() => undefined);
  }
}
