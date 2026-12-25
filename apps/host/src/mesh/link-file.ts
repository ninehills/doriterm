import { readFileSync } from "node:fs";

/**
 * The link or code in a `--from-file` file: its first non-blank line, trimmed, or "" when it has none. `mesh join`
 * joins with it, and setup checks and hides the same line (#1200, #1917).
 */
export function linkInFile(file: string): string {
  return (
    readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}
