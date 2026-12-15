import { lstatSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localRequest, type LoomrHandler } from "./http.ts";

export const loomrSocketPath = (dir: string): string => join(dir, "loomr.sock");

async function removeStaleSocket(unix: string): Promise<void> {
  const previous = lstatSync(unix, { throwIfNoEntry: false });
  if (!previous) return;
  if (!previous.isSocket()) throw new Error(`${unix} is not a socket`);
  try {
    const socket = await Bun.connect({ unix, socket: { data() {} } });
    socket.end();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ECONNREFUSED")) throw error;
    const current = lstatSync(unix, { throwIfNoEntry: false });
    if (!current) return;
    if (current.isSocket() && previous.dev === current.dev && previous.ino === current.ino) {
      unlinkSync(unix);
      return;
    }
  }
  throw new Error(`${unix} is already in use`);
}

export async function openLoomrSocket(stateDir: string | undefined, loomr: LoomrHandler): Promise<() => Promise<void>> {
  const dir = stateDir ?? mkdtempSync(join(tmpdir(), "dh-loomr-"));
  const unix = loomrSocketPath(dir);
  const cleanup = () => {
    if (stateDir === undefined) rmdirSync(dir);
  };
  try {
    await removeStaleSocket(unix);
    const server = Bun.serve({
      unix,
      fetch(request) {
        const url = new URL(request.url);
        return loomr(localRequest(request, url.pathname + url.search));
      },
    });
    return () => server.stop(true).finally(cleanup);
  } catch (error) {
    cleanup();
    throw error;
  }
}
