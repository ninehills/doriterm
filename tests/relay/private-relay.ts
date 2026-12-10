import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const IN_REPO_RELAY_DIR = resolve(REPO_ROOT, "apps/relay");

/** The relay package directory used by `tests/relay` and `relay:dev` (`DORIFACE_RELAY_DIR` overrides). */
export const relayDir = (): string => process.env["DORIFACE_RELAY_DIR"] ?? IN_REPO_RELAY_DIR;

export async function fetchRelay(): Promise<string> {
  const dir = relayDir();
  if (!existsSync(dir)) {
    throw new Error(`relay directory does not exist: ${dir}`);
  }
  return dir;
}

async function main(command: string | undefined, rest: readonly string[]): Promise<number> {
  if (command === "notice") {
    console.log("tests/relay skipped: run `bun run relay:test` to run the relay suites against apps/relay.");
    return 0;
  }
  if (command !== "fetch" && command !== "test" && command !== "dev") {
    console.error("usage: bun tests/relay/private-relay.ts fetch|test|dev|notice [args]");
    return 2;
  }
  const dir = await fetchRelay();
  if (command === "fetch") return 0;
  const hasExplicitPath = rest.some((arg) => !arg.startsWith("-"));
  const testArgs = hasExplicitPath ? rest : ["./tests/relay", ...rest];
  const argv =
    command === "test"
      ? [process.execPath, "test", "--path-ignore-patterns", ".relay/**", ...testArgs]
      : [join(dir, "node_modules", ".bin", "wrangler"), "dev", ...rest];
  const proc = Bun.spawn(argv, {
    cwd: command === "test" ? REPO_ROOT : dir,
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, DORIFACE_RELAY_DIR: dir },
  });
  return proc.exited;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv[2], process.argv.slice(3));
}
