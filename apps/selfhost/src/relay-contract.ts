import {
  createStandaloneRelay,
  parseRelayConfig,
  type RelaySocketData,
  type StandaloneRelay,
  type StandaloneRelayOptions,
} from "../../relay/src/index.ts";

export {
  createStandaloneRelay,
  parseRelayConfig,
  type RelaySocketData,
  type StandaloneRelay,
  type StandaloneRelayOptions,
};

export function loadStandaloneRelay(options: {
  readonly relayOrigin: string;
  readonly dbPath: string;
  readonly env: Record<string, string | undefined>;
}): StandaloneRelay {
  const config = parseRelayConfig(options.env);
  return createStandaloneRelay({
    relayOrigin: options.relayOrigin,
    dbPath: options.dbPath,
    config,
  });
}
