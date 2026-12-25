import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { forwardedTarget } from "../config/direct-target.ts";

/** How much one direction may queue before the forward closes instead of growing: both sides close with 1009. */
export const FORWARD_QUEUE_BYTES = 1024 * 1024;
/** The largest frame forwarded; hc's own frames are far smaller, so a larger one is not ours to carry. */
export const FORWARD_FRAME_BYTES = 16 * 1024 * 1024;
const CLOSE_OVERFLOW = 1009;
/**
 * The only text frames carried: the direct path's keepalive. The page pings and the host answers; without it the host
 * closes a session that went quiet, and the page reattaches (#1040).
 */
const PAGE_TEXT = "ping";
const HOST_TEXT = "pong";

/** One rendered page's socket to the host: a capability names one target, for one window, once. */
interface Capability {
  readonly windowId: number;
  readonly target: string;
  readonly defaultTarget: boolean;
  used: boolean;
}

interface LiveForward {
  readonly close: () => void;
  readonly defaultTarget: boolean;
}

export type DirectForwardAnswer = { readonly url: string } | { readonly refused: string };

export interface DirectForwarderDeps {
  /** The only origin a forward is taken from: the app's own page. */
  readonly origin: string;
  /**
   * The direct addresses this shell resolved itself for a paired or configured machine, read at every step: the only
   * hosts and ports it forwards to. The page can pick one of them, never add to them.
   */
  readonly allowed?: (() => readonly string[]) | undefined;
  /** Where a refusal is written; the line never repeats what the page asked for. */
  readonly log?: ((line: string) => void) | undefined;
  /** For tests: the outbound socket. */
  readonly dial?: ((target: string) => WebSocket) | undefined;
  /** For tests: the capability's bytes. */
  readonly capability?: (() => string) | undefined;
}

const capabilityOf = (): string => randomBytes(16).toString("base64url");

const sendTo = (socket: WebSocket, frame: Buffer | string): void =>
  typeof frame === "string" ? socket.send(frame) : socket.send(frame, { binary: true });

const closeSocket = (socket: WebSocket, code?: number, reason?: string): void => {
  if (socket.readyState === WebSocket.OPEN) {
    if (code !== undefined) socket.close(code, reason);
    else socket.close();
  } else if (socket.readyState === WebSocket.CONNECTING) {
    socket.terminate();
  }
};

/**
 * The byte forwarder behind #449: a page on the app origin asks for one capability, then dials
 * `ws://127.0.0.1:<port>/<capability>`; the shell opens one of the direct addresses it resolved itself (`allowed`) and
 * copies frames between them. Any other host or port is refused before a socket is opened.
 * It never terminates, decrypts or inspects them: Noise runs end to end in the page, so the shell carries ciphertext.
 */
export class DirectForwarder {
  readonly #deps: DirectForwarderDeps;
  readonly #capabilities = new Map<string, Capability>();
  readonly #live = new Map<number, Set<LiveForward>>();
  #target: string | undefined;
  #server: Server | undefined;
  #port = 0;

  constructor(deps: DirectForwarderDeps) {
    this.#deps = deps;
  }

  /**
   * The address the page saved, kept only when it is one the shell resolved itself; anything else leaves no target. A
   * change drops forwards and capabilities bound to the previous default target.
   */
  setTarget(value: string): boolean {
    const asked = forwardedTarget(value);
    const target = asked !== undefined && this.#resolved(asked) ? asked : undefined;
    if (target === undefined && value.trim() !== "")
      this.#refused("the page named an address this app did not resolve");
    if (target !== this.#target) {
      this.#target = target;
      this.#dropDefaultTarget();
    }
    return target !== undefined;
  }

  /** Issues one capability to `windowId` for `explicitTarget` (or the saved target), bound once per socket. */
  async issue(windowId: number, explicitTarget?: string): Promise<DirectForwardAnswer> {
    const defaultTarget = explicitTarget === undefined;
    const target = defaultTarget ? this.#target : forwardedTarget(explicitTarget);
    if (target === undefined || (defaultTarget && !this.#resolved(target))) {
      return { refused: defaultTarget ? "no direct address to forward to" : "unusable direct address" };
    }
    const port = await this.#listen();
    const capability = (this.#deps.capability ?? capabilityOf)();
    this.#capabilities.set(capability, { windowId, target, defaultTarget, used: false });
    return { url: `ws://127.0.0.1:${port}/${capability}` };
  }

  /** Forgets a capability the page gave up on, so a late upgrade is refused instead of opening a socket. */
  cancel(url: string): boolean {
    const capability = url.slice(url.lastIndexOf("/") + 1);
    return this.#capabilities.delete(capability);
  }

  /** A window that reloaded, navigated away or closed keeps no capability and no socket. */
  dropWindow(windowId: number): void {
    for (const [capability, entry] of this.#capabilities)
      if (entry.windowId === windowId) this.#capabilities.delete(capability);
    for (const entry of this.#live.get(windowId) ?? []) entry.close();
    this.#live.delete(windowId);
  }

  /** Every window's forward, on quit. */
  dropAll(): void {
    this.#capabilities.clear();
    for (const entries of this.#live.values()) for (const entry of entries) entry.close();
    this.#live.clear();
  }

  #dropDefaultTarget(): void {
    for (const [capability, entry] of this.#capabilities)
      if (entry.defaultTarget) this.#capabilities.delete(capability);
    for (const entries of this.#live.values()) {
      for (const entry of Array.from(entries)) if (entry.defaultTarget) entry.close();
    }
  }

  async stop(): Promise<void> {
    this.dropAll();
    const server = this.#server;
    this.#server = undefined;
    this.#port = 0;
    if (server === undefined) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #listen(): Promise<number> {
    if (this.#server !== undefined) return this.#port;
    const server = createServer((_request: IncomingMessage, response) => {
      response.writeHead(404, { "content-type": "text/plain" }).end("not a forwarder route");
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: FORWARD_FRAME_BYTES });
    server.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head, wss));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    this.#server = server;
    this.#port = typeof address === "object" && address !== null ? address.port : 0;
    return this.#port;
  }

  /** Whether `target` (normalised) is one of the addresses the shell resolved. */
  #resolved(target: string): boolean {
    const allowed = this.#deps.allowed;
    return allowed === undefined || allowed().some((address) => forwardedTarget(address) === target);
  }

  #refused(reason: string): void {
    (this.#deps.log ?? console.warn)(`direct forward refused: ${reason}`);
  }

  #refuse(socket: Duplex, status: number, reason: string): void {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    socket.destroy();
  }

  /**
   * Every check that must pass before an outbound socket is opened: path, Host, Origin, an unused capability, and a
   * target the shell still resolves.
   */
  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, wss: WebSocketServer): void {
    const host = request.headers.host ?? "";
    if (host !== `127.0.0.1:${this.#port}`) return this.#refuse(socket, 403, "refused host");
    if ((request.headers.origin ?? "") !== this.#deps.origin) return this.#refuse(socket, 403, "refused origin");
    const path = request.url ?? "";
    const capability = path.startsWith("/") ? path.slice(1) : "";
    const entry = this.#capabilities.get(capability);
    if (entry === undefined || entry.used) return this.#refuse(socket, 403, "refused capability");
    if (entry.defaultTarget && !this.#resolved(entry.target)) {
      this.#capabilities.delete(capability);
      this.#refused("the address is no longer one this app resolved");
      return this.#refuse(socket, 403, "refused target");
    }
    entry.used = true;
    this.#capabilities.delete(capability);
    const { target, defaultTarget, windowId } = entry;
    wss.handleUpgrade(request, socket, head, (page) => this.#bridge(windowId, target, defaultTarget, page));
  }

  /** Copies frames both ways until either side closes; the size limits are the only thing it reads. */
  #bridge(windowId: number, target: string, defaultTarget: boolean, page: WebSocket): void {
    const outbound = (this.#deps.dial ?? ((url: string) => new WebSocket(url)))(target);
    let closed = false;
    let heldBytes = 0;
    // Frames the page sends while the target is still connecting: the page's first handshake message is one of them.
    const held: (Buffer | typeof PAGE_TEXT)[] = [];
    const close = (code?: number, reason?: Buffer): void => {
      if (closed) return;
      closed = true;
      held.length = 0;
      const valid = code !== undefined && (code === 1000 || code === 1001 || (code >= 3000 && code <= 4999));
      const abnormal = code === 1006;
      const text = valid && reason !== undefined ? reason.toString("utf8").slice(0, 123) : undefined;
      if (abnormal) {
        page.terminate();
        outbound.terminate();
      } else {
        closeSocket(page, valid ? code : undefined, text);
        closeSocket(outbound, valid ? code : undefined, text);
      }
      this.#live.get(windowId)?.delete(live);
    };
    const live: LiveForward = { close: () => close(), defaultTarget };
    const overflow = (): void => {
      page.close(CLOSE_OVERFLOW, "too much queued");
      outbound.close(CLOSE_OVERFLOW, "too much queued");
      close();
    };
    const entries = this.#live.get(windowId) ?? new Set<LiveForward>();
    entries.add(live);
    this.#live.set(windowId, entries);

    page.on("message", (data: Buffer, binary: boolean) => {
      if (!binary && String(data) !== PAGE_TEXT) return close();
      const frame = binary ? data : PAGE_TEXT;
      if (outbound.readyState === WebSocket.CONNECTING) {
        heldBytes += data.byteLength;
        if (heldBytes > FORWARD_QUEUE_BYTES) return overflow();
        held.push(frame);
        return undefined;
      }
      if (outbound.readyState !== WebSocket.OPEN) return close();
      if (outbound.bufferedAmount > FORWARD_QUEUE_BYTES) return overflow();
      sendTo(outbound, frame);
    });
    outbound.on("open", () => {
      for (const frame of held.splice(0)) sendTo(outbound, frame);
      heldBytes = 0;
    });
    outbound.on("message", (data: Buffer, binary: boolean) => {
      if (!binary && String(data) !== HOST_TEXT) return close();
      if (page.bufferedAmount > FORWARD_QUEUE_BYTES) return overflow();
      if (page.readyState === WebSocket.OPEN) sendTo(page, binary ? data : HOST_TEXT);
    });
    page.on("close", (code: number, reason: Buffer) => close(code, reason));
    outbound.on("close", (code: number, reason: Buffer) => close(code, reason));
    page.on("error", () => close());
    outbound.on("error", () => close());
  }
}
