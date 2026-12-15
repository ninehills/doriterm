import { METHODS } from "node:http";
import { parseArgs } from "node:util";
import { defaultStateDir, isRecord } from "../state/files.ts";
import { loomrSocketPath } from "./socket.ts";

export const LOOMR_RPC_USAGE = "doriface-host loomr-rpc [--state-dir <dir>]";

function requestHeaders(input: unknown): Headers {
  const headers = new Headers();
  if (input === undefined) return headers;
  if (!isRecord(input)) throw new Error("headers must be a JSON object");
  for (const [name, value] of Object.entries(input)) {
    if (typeof value !== "string" || /[\r\n]/.test(value)) throw new Error("expected single-line string headers");
    headers.set(name, value);
  }
  for (const name of ["origin", "host", "content-length", "transfer-encoding", "connection", "upgrade"]) {
    headers.delete(name);
  }
  return headers;
}

function requestBody(value: unknown, method: string): Buffer | null {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("bodyBase64 must be a string");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("invalid bodyBase64");
  if (method === "GET" || method === "HEAD") throw new Error(`${method} cannot have a request body`);
  return bytes;
}

function parseRequest(input: unknown) {
  if (!isRecord(input)) throw new Error("expected a JSON request object");
  const { method, path, headers, bodyBase64 } = input;
  if (typeof method !== "string" || !METHODS.includes(method)) throw new Error("invalid HTTP method");
  if (typeof path !== "string" || !path.startsWith("/api/")) throw new Error("path must start with /api/");
  if (path.includes("#") || /\.\.|\\|\p{Cc}/u.test(decodeURIComponent(path))) throw new Error("invalid API path");
  return { path, method, headers: requestHeaders(headers), body: requestBody(bodyBase64, method) };
}

export async function loomrRpc(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({ args: [...args], options: { "state-dir": { type: "string" } } });
  const dir = values["state-dir"] ?? defaultStateDir(process.env);
  if (!dir) throw new Error("--state-dir needs a directory");
  const unix = loomrSocketPath(dir);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await Bun.stdin.bytes());
  const { method, path, headers, body } = parseRequest(JSON.parse(text));
  const response = await fetch(`http://localhost${path}`, { unix, method, headers, body, redirect: "manual" }).catch(
    (error: unknown) => {
      throw new Error(`cannot reach ${unix}: ${String(error)}`);
    },
  );
  const result = {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64"),
  };
  await Bun.write(Bun.stdout, `${JSON.stringify(result)}\n`);
  return 0;
}
