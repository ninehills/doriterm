import { basename } from "node:path";
import type { ShellWord } from "./shell-words.ts";

export const ARGV_HEAD = 3;
export const MAX_WORD = 80;
export const REDACTED = "<redacted>";

/**
 * Programs whose first positional word names what they do (`git status`, `systemctl restart`): that word is metadata.
 * Every other positional word of every program is payload (a path, a host, a password, a message) and is redacted.
 */
const SUBCOMMAND_PROGRAMS: ReadonlySet<string> = new Set([
  "apt",
  "apt-get",
  "aws",
  "brew",
  "bun",
  "bunx",
  "cargo",
  "docker",
  "doriface-host",
  "gh",
  "git",
  "go",
  "hc",
  "herdr-core",
  "just",
  "kubectl",
  "launchctl",
  "make",
  "npm",
  "npx",
  "pip",
  "pip3",
  "pnpm",
  "podman",
  "systemctl",
  "tmux",
  "uv",
  "wrangler",
  "yarn",
]);
/**
 * Programs that run the command after them (`sudo systemctl ...`) and the builtins that take assignments (`export
 * K=v`): the words after them are read as at a command's start, so an assignment keeps its name and nothing else.
 */
const WRAPPERS: ReadonlySet<string> = new Set([
  "command",
  "declare",
  "env",
  "exec",
  "export",
  "local",
  "nice",
  "nohup",
  "readonly",
  "sudo",
  "time",
  "typeset",
]);

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=/;
const LONG = /^--[A-Za-z0-9][\w.-]*$/;
const SHORT = /^-[A-Za-z0-9]$/;
const SUBCOMMAND = /^[a-z][a-z0-9-]*$/;
/** Backstops for the words kept as metadata: a URL's `user:password@`, and token-shaped strings. */
const USERINFO = /([A-Za-z][\w+.-]*:\/\/)[^/\s@]+@/g;
const TOKEN =
  /(?:gh[pousr]_|github_pat_|glpat-|xox[a-z]-|sk-|AKIA|eyJ)[\w.-]{8,}|(?=[\w+-]*\d)(?=[\w+-]*[A-Za-z])[\w+-]{32,}={0,2}/g;

const cut = (text: string): string => (text.length <= MAX_WORD ? text : `${text.slice(0, MAX_WORD - 1)}\u2026`);

/** A word kept as metadata, as written (its quoting intact), with the backstops applied and cut to MAX_WORD. */
export const metadata = (raw: string): string => cut(raw.replace(USERINFO, `$1${REDACTED}@`).replace(TOKEN, REDACTED));

/**
 * An option word: its name is metadata, any value attached to it is payload. `--name` stays, `--name=v` keeps the name,
 * `-x` stays, and `-xVALUE` keeps only `-x`, since a short option's attached value (`-uuser:pw`, `-pPASS`) cannot be
 * told from a bundle of flags. Undefined when the word is no option.
 */
export function optionWord(text: string): string | undefined {
  if (text === "--") return text;
  if (!text.startsWith("-") || text.length < 2) return undefined;
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    const name = eq === -1 ? text : text.slice(0, eq);
    if (!LONG.test(name)) return REDACTED;
    return eq === -1 ? name : `${name}=${REDACTED}`;
  }
  if (SHORT.test(text)) return text;
  return /^-[A-Za-z0-9]/.test(text) ? `${text.slice(0, 2)}${REDACTED}` : REDACTED;
}

/** The words of an argv, each read as written: no word of an argv is an operator. */
export const argvWords = (argv: readonly unknown[]): ShellWord[] =>
  argv.map((word) => {
    const text = typeof word === "string" ? word : String(word);
    return { raw: text, text, operator: false };
  });

/**
 * The first `limit` words of a command as the audit log keeps them. A program name, an operator, an option's name and
 * a listed program's subcommand are metadata; an assignment keeps its name; every other word is redacted whole. Words
 * past `limit` are never read.
 */
export function commandHead(words: readonly ShellWord[], limit = ARGV_HEAD): string[] {
  const head: string[] = [];
  let expect: "program" | "subcommand" | "args" = "program";
  for (const word of words) {
    if (head.length >= limit) break;
    if (word.operator) {
      head.push(word.raw);
      expect = "program";
      continue;
    }
    const assignment = ASSIGNMENT.exec(word.text);
    const option = optionWord(word.text);
    if (expect === "program" && assignment !== null) head.push(`${assignment[1]}=${REDACTED}`);
    else if (option !== undefined) head.push(option);
    else if (expect === "program") {
      head.push(metadata(word.raw));
      const program = basename(word.text);
      expect = WRAPPERS.has(program) ? "program" : SUBCOMMAND_PROGRAMS.has(program) ? "subcommand" : "args";
    } else if (expect === "subcommand" && SUBCOMMAND.test(word.text)) {
      head.push(word.raw);
      expect = "args";
    } else {
      head.push(REDACTED);
      expect = "args";
    }
  }
  return head;
}
