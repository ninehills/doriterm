export const MCP_SKILL_RESOURCE_URI = "doriterm://skill/hc.md";
export const MCP_SKILL_PROMPT_NAME = "doriterm";

export interface McpResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpPromptDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

export const MCP_SKILL_RESOURCES: readonly McpResourceDefinition[] = [
  {
    uri: MCP_SKILL_RESOURCE_URI,
    name: "hc-skill",
    title: "Doriterm Agent & Terminal Manual",
    description: "Complete MCP usage manual aligned with `hc --skill` for agents, terminals, and remote files.",
    mimeType: "text/markdown",
  },
];

export const MCP_SKILL_PROMPTS: readonly McpPromptDefinition[] = [
  {
    name: MCP_SKILL_PROMPT_NAME,
    title: "Doriterm Manual",
    description: "Load the complete Doriterm MCP manual for delegating agents, managing terminals, and remote files.",
  },
];

export const MCP_SERVER_INSTRUCTIONS = `Doriterm runs persistent terminals, interactive agents, commands, and remote file tools across your mesh cluster.

Workflow (aligned with \`hc --skill\`):
1. Interactive agents:
   - Check \`list_templates\` first, then launch via \`run_terminal\` with \`argv: [templateOrAgent, task]\`, \`name\`, \`cwd\`, and \`machine\`.
   - Always run agents interactively—NEVER use one-shot print modes (e.g. \`-p\`). Codex (direct or template) MUST pass \`--no-daemon\`.
   - Check \`first_message.sent\`. If false (also kept in \`get_terminal\`), the task was NOT sent: call \`read_terminal\`, clear trust/menu dialogs with \`send_terminal\` \`keys\` (e.g. \`["down","enter"]\`), then send. Never blindly resend after a failed send without reading first.
2. Collaborate & wait (NO sleep/polling):
   - Use \`send_terminal\` (\`wait: true\`, \`if: "idle" | "working"\`), \`wait_terminal\`, \`read_terminal\`, and \`get_terminal\`.
   - NEVER sleep or poll. For plain programs (builds, servers), use \`wait_terminal\` with \`output\` to match readiness logs printed after wait starts. \`reason: "timeout"\` is a check-in, not failure.
3. OSC 7501 status & \`blocked\` red line:
   - \`state\` is \`live\`/\`finished\`; \`status.state\` (\`idle\`, \`working\`, \`done\`, \`blocked\`, \`error\`) comes from OSC 7501 (plain programs report none—never guess from screen text).
   - On \`blocked\`: call \`read_terminal\` and ask the user. NEVER use \`force: true\` to bypass permission approval; use \`keys\` for trust/menu prompts.
4. Commands, files & cleanup:
   - Short commands (<=60s default, max 600s): \`exec_command\`. Slow jobs/servers: \`run_terminal\` + \`wait_terminal\`.
   - Remote files: \`read_file\`, \`write_file\`, \`edit_file\`, \`search_files\` (prefer explicit paths or \`cwd\`).
   - Only touch and clean up (\`manage_terminal\` \`kill\` then \`rm\`) terminals you started or the user named; \`list_terminals\` includes all live work.

Full manual: resource \`${MCP_SKILL_RESOURCE_URI}\` or prompt \`${MCP_SKILL_PROMPT_NAME}\`.`;

export const MCP_SKILL_MANUAL_MD = `# Doriterm MCP Manual (\`hc --skill\`)

Doriterm runs persistent terminals, interactive agents, commands, and remote file tools across your mesh cluster. People can attach and take over any live terminal.

## 1. Discover machines & templates

Check \`list_machines\` and \`list_templates\` (templates live in \`~/.config/herdr-core/templates/<name>.md\`) before starting an agent:

\`\`\`json
{ "name": "list_machines", "arguments": {} }
{ "name": "list_templates", "arguments": { "machine": "devbox" } }
\`\`\`

## 2. Delegate tasks to interactive agents

- Prefer a role template via \`run_terminal\` with \`argv: [templateName, task]\` (plus \`name\`, \`cwd\`, tight scope, no subagents unless asked).
- Always run agents interactively—NEVER use \`pi -p\`, \`claude -p\`, or one-shot print modes.
- Codex (direct or template) MUST include \`--no-daemon\`, or its commands run outside \`hc\`.
- Put the first task in \`argv\` (template launches wait up to 60s for readiness), or start bare, call \`wait_terminal\`, then \`send_terminal\`.

\`\`\`json
{
  "name": "run_terminal",
  "arguments": {
    "machine": "devbox", "name": "review", "cwd": "/srv/app",
    "argv": ["reviewer", "Review only src/auth.ts. Read-only; no subagents."]
  }
}
{
  "name": "run_terminal",
  "arguments": {
    "machine": "devbox", "name": "fix", "cwd": "/srv/app",
    "argv": ["codex", "--no-daemon", "Fix failing test in src/auth.ts only."]
  }
}
\`\`\`

Always check \`first_message.sent\`. If \`false\`, the task was NOT delivered (\`get_terminal\` keeps \`first_message.reason\`): call \`read_terminal\`, resolve trust/menu prompts via \`send_terminal\` \`keys\` (e.g. \`["down","enter"]\`), then send. Never blindly resend after a failed send without reading first.

## 3. Collaborate, wait & read (NO sleep/polling)

\`\`\`json
{ "name": "get_terminal", "arguments": { "terminal": "devbox/review" } }
{ "name": "send_terminal", "arguments": { "terminal": "devbox/review", "text": "Check edge cases", "wait": true, "if": "idle" } }
{ "name": "wait_terminal", "arguments": { "terminal": "devbox/review", "timeoutSeconds": 180 } }
{ "name": "read_terminal", "arguments": { "terminal": "devbox/review", "lines": 100 } }
{ "name": "send_terminal", "arguments": { "terminal": "devbox/review", "interrupt": true } }
\`\`\`

- \`wait_terminal\` \`reason: "timeout"\` is a check-in, not failure; wait again.
- \`read_terminal\` \`lines: 0\` reads only the visible screen. While \`status\` is \`working\`, \`blocked\`, or \`error\`, history reads return only the screen immediately without scrolling.
- \`get_terminal\` reports \`state\`, \`status\`, \`first_message\`, launch \`cwd\`, and live \`foreground.cwd\`.

## 4. Slow programs, short commands & remote files

- Short non-interactive commands (<=60s default, max 600s): \`exec_command\`.
- Slow builds/tests/servers: \`run_terminal\` (\`rm: true\` if you do not need post-exit \`read_terminal\`) + \`wait_terminal\` (\`output\` matches text printed after wait starts).
- Remote files: \`read_file\`, \`write_file\` (atomic, creates parent dirs), \`edit_file\` (exact unique match, atomic), \`search_files\`. Remote relative paths start at that machine's home unless \`cwd\` is set; prefer explicit paths.

\`\`\`json
{ "name": "exec_command", "arguments": { "machine": "devbox", "cwd": "/srv/app", "command": "git diff --stat" } }
{ "name": "run_terminal", "arguments": { "machine": "devbox", "name": "web", "cwd": "/srv/app", "command": "bun dev" } }
{ "name": "wait_terminal", "arguments": { "terminal": "devbox/web", "output": "listening", "timeoutSeconds": 60 } }
\`\`\`

## 5. OSC 7501 status, \`blocked\` red line & cleanup

- \`state\` is \`live\`/\`finished\`. \`status.state\` (\`idle\`, \`working\`, \`done\`, \`blocked\`, \`error\`) comes from OSC 7501; plain programs report none—never infer status from screen text.
- \`blocked\` needs human input (permission/question/auth): call \`read_terminal\` and ask the user. NEVER use \`force: true\` to bypass permission approval. On \`error\`, read first, then send or kill.
- \`keep: true\` replaces a lost program with a recovery shell in place, never rerunning the task.
- Only touch and clean up terminals you started or the user named: \`manage_terminal\` \`action: "kill"\`, then \`action: "rm"\`. \`list_terminals\` includes all live work.
`;
