export {
  DEFAULT_AUTH_TIMEOUT_MS,
  DEFAULT_HOLD_WINDOW_MS,
  DEFAULT_PASS_REQUEST_S,
  DEFAULT_PASS_TTL_S,
  DEFAULT_PENDING_TIMEOUT_MS,
  DEFAULT_PROOF_REPLAY_S,
  DEFAULT_PROOF_WINDOW_S,
  parseRelayConfig,
  type PairSlotLimits,
  type PassKeyRing,
  type PassPolicy,
  type RateLimitsConfig,
  type RelayConfig,
  type RoomLimits,
} from "./config.ts";
export {
  createStandaloneRelay,
  type RelaySocketData,
  type StandaloneRelay,
  type StandaloneRelayOptions,
} from "./standalone.ts";
