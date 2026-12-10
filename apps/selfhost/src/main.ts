import { parseSelfhostConfig } from "./config.ts";
import { loadStandaloneRelay } from "./relay-contract.ts";
import { startSelfhostServer } from "./server.ts";

function main(): void {
  const config = parseSelfhostConfig(process.env, Bun.argv.slice(2));
  const relay = loadStandaloneRelay({
    relayOrigin: config.origin,
    dbPath: config.relayDbPath,
    env: config.relayEnv,
  });

  const running = startSelfhostServer({
    config,
    relay,
    log: (line) => console.error(line),
  });

  console.log(
    `doriface-selfhost listening on ${config.host}:${running.server.port} (origin=${config.origin}, relay=on, mcp=${running.mcpGateway === undefined ? "off" : "on"})`,
  );

  const shutdown = (): void => {
    running.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (import.meta.main) {
  main();
}
