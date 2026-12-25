import { fingerprintOf } from "@doriface/crypto";
import type { Peer } from "../e2ee/authorize.ts";
import type { AuditCaller } from "./audit-tap.ts";

/**
 * The caller as this host authenticated its session key: a mesh member or client by its card's name and hostId, any
 * other key by the short id `doriface-host devices list` shows for it.
 */
export function auditCallerOf(peer: Peer, key: Uint8Array): AuditCaller {
  if (peer.kind === "member" || peer.kind === "client") {
    return { kind: peer.kind, id: peer.member.hostId, name: peer.member.name };
  }
  return { kind: "device", id: fingerprintOf(key).replaceAll(" ", "").slice(0, 8) };
}
