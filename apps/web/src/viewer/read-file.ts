import type { HcConnection } from "@doriface/client";
import {
  containedBytesArgv,
  FILE_REFUSALS,
  fileBytesArgv,
  OUTSIDE_ROOT_EXIT,
  parseFileBytes,
  type ReadRoot,
} from "@doriface/protocol";
import { t } from "@doriface/ui";
import { formatSize } from "./viewer-kind.ts";

/** The most a viewer reads: hc keeps 8 MB of a program's output, and a preview never needs more (design, screen 5). */
export const VIEW_LIMIT = 8 * 1024 * 1024 - 4096;

export const tooLargeMessage = (name: string, size: number): string =>
  t("{name} is {size}, larger than the {limit} preview limit.", {
    name,
    size: formatSize(size),
    limit: formatSize(VIEW_LIMIT + 4096),
  });

export type FileRead =
  | { readonly kind: "read"; readonly size: number; readonly data: Uint8Array }
  | { readonly kind: "too-large"; readonly size: number }
  | { readonly kind: "not-found"; readonly reason: string }
  | { readonly kind: "refused"; readonly reason: string };

const decode = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

type FileConnection = {
  call(
    method: "machine.exec",
    params: { argv: string[]; on?: string; timeout: number },
  ): Promise<{
    code?: number | null;
    stdout: string;
    stderr: string;
  }>;
};

/** Whether an absolute (or `~/`) path is a regular file on its machine (`on`; this core when null): a stat, no bytes. */
export async function isFile(connection: HcConnection, path: string, on: string | null): Promise<boolean> {
  const reply = await connection.call("machine.exec", {
    argv: [...fileBytesArgv(path, 0, 0)],
    ...(on === null ? {} : { on }),
    timeout: 10,
  });
  return reply.code === 0;
}

/** A file's bytes on its machine (`on`; this core when null), or why it was not read. */
export function readFile(connection: FileConnection, path: string, on: string | null): Promise<FileRead> {
  return readBytes(connection, fileBytesArgv(path, 0, VIEW_LIMIT + 1), on);
}

/** A file's bytes as `readFile` reads them, refused when its physical path is outside `root` on its machine. */
export function readContainedFile(
  connection: FileConnection,
  path: string,
  on: string | null,
  root: ReadRoot,
): Promise<FileRead> {
  return readBytes(connection, containedBytesArgv(root, path, 0, VIEW_LIMIT + 1), on);
}

async function readBytes(connection: FileConnection, argv: readonly string[], on: string | null): Promise<FileRead> {
  const reply = await connection.call("machine.exec", {
    argv: [...argv],
    ...(on === null ? {} : { on }),
    timeout: 60,
  });
  const code = reply.code ?? null;
  if (code === OUTSIDE_ROOT_EXIT) return { kind: "refused", reason: "outside" };
  if (code !== 0) {
    const said = new TextDecoder().decode(decode(reply.stderr)).trim();
    const refusal = code === null ? undefined : FILE_REFUSALS[code];
    return {
      kind: code === 3 ? "not-found" : "refused",
      reason: refusal !== undefined ? t(refusal) : said || t("exit {code}", { code: code ?? t("by signal") }),
    };
  }
  const { size, data } = parseFileBytes(decode(reply.stdout));
  return data.length > VIEW_LIMIT || size > VIEW_LIMIT ? { kind: "too-large", size } : { kind: "read", size, data };
}

/** Read-time only: the shared layout keeps its originating machine (#3398). Relative links arrive resolved from cwd. */
export async function readViewerFile(
  connection: FileConnection,
  path: string,
  on: string | null,
  fallback = true,
): Promise<FileRead & { readonly on: string | null }> {
  const remote = await readFile(connection, path, on);
  if (!fallback || remote.kind !== "not-found" || on === null || !(path.startsWith("/") || path.startsWith("~/")))
    return { ...remote, on };
  const local = await readFile(connection, path, null);
  return local.kind === "not-found"
    ? { ...local, on: null, reason: t("No such file on {machine} or local: {path}", { machine: on, path }) }
    : { ...local, on: null };
}
