import { existsSync, watch } from "node:fs";
import { join } from "node:path";

/** Resolves once `file` exists, watching its folder; rejects after `ms`. */
export async function fileAppears(file: string, ms: number): Promise<void> {
  const folder = join(file, "..");
  const seen = Promise.withResolvers<void>();
  const watcher = watch(folder, () => {
    if (existsSync(file)) seen.resolve();
  });
  const timer = setTimeout(() => seen.reject(new Error(`${file} did not appear in ${ms} ms`)), ms);
  if (existsSync(file)) seen.resolve();
  try {
    await seen.promise;
  } finally {
    clearTimeout(timer);
    watcher.close();
  }
}
