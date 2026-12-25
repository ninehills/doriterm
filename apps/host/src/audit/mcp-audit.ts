import { field } from "../rpc-lines.ts";
import { mcpCallOf } from "./audit-call.ts";
import { type AuditContext, type AuditOutcome, recordOf } from "./audit-tap.ts";

/** How an MCP tool call was answered, or undefined when it ended unanswered (cancelled, or its session closed). */
export type McpAnswer = { readonly value: unknown; readonly isError: boolean } | undefined;

/** Starts the record of one MCP tool call; the first answer given ends it, and later ones are ignored. */
export type McpAudit = (args: readonly string[]) => (answer: McpAnswer) => void;

function outcomeOf(answer: McpAnswer): AuditOutcome {
  if (answer === undefined) return { result: "closed" };
  const exit = field(answer.value, "exitCode");
  return {
    result: answer.isError ? "error" : "ok",
    ...(typeof exit === "number" ? { exit } : {}),
  };
}

/**
 * The audit of an MCP session's tool calls (#2509): one record per call with the first words of its arguments, never
 * its stdin or what it answered beyond the exit code.
 */
export function mcpAudit(context: AuditContext): McpAudit {
  const now = context.now ?? Date.now;
  return (args) => {
    const call = mcpCallOf(args);
    const started = now();
    let done = false;
    return (answer) => {
      if (done) return;
      done = true;
      context.sink.append(recordOf(context, call, started, outcomeOf(answer)));
    };
  };
}
