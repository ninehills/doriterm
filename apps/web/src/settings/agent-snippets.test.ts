import { expect, test } from "bun:test";
import { AGENTS, agentPrompt, agentSnippet } from "./agent-snippets.ts";

const hostId = "h4xq9k2m";
const link = "doriface://pair#p=abc123";

test("the agents set up by hand, in order: Claude Code, Codex, Cursor, then any other (without OmO)", () => {
  expect(AGENTS).toEqual(["claude-code", "codex", "cursor", "other"]);
});

test("each by-hand snippet is what that agent reads", () => {
  const config = { mcpServers: { doriterm: { command: "doriface-host", args: ["connect", "--mcp", hostId] } } };
  // The JSON agents read it as an object: its layout is free, what it parses to is not.
  for (const agent of ["cursor", "other"] as const) {
    expect(JSON.parse(agentSnippet(agent, hostId).text)).toEqual(config);
  }
  expect(agentSnippet("claude-code", hostId)).toEqual({
    title: "Claude Code",
    where: null,
    text: `claude mcp add doriterm -- doriface-host connect --mcp ${hostId}`,
  });
  expect(agentSnippet("codex", hostId)).toEqual({
    title: "Codex",
    where: "~/.codex/config.toml",
    text: `[mcp_servers.doriterm]\ncommand = "doriface-host"\nargs = ["connect", "--mcp", "${hostId}"]`,
  });
  expect([agentSnippet("cursor", hostId).where, agentSnippet("other", hostId).where]).toEqual([
    ".cursor/mcp.json",
    "its MCP settings",
  ]);
});

test("the prompt installs without a service, pairs once with the link and adds the server by host id (no OmO)", () => {
  const prompt = agentPrompt(link, hostId);
  expect(prompt).toBe(
    "Connect yourself to my Doriterm. Run these in a terminal on this computer:\n" +
      "1. If doriface-host is not installed: curl -fsSL https://dori.ninehills.tech | sh -s -- --no-service --no-pair\n" +
      `2. Pair this computer once: doriface-host connect --mcp '${link}' < /dev/null\n` +
      `3. Add an MCP server named doriterm to your own MCP settings that runs: doriface-host connect --mcp ${hostId}\n` +
      "Then tell me it is connected.",
  );
  expect(prompt.toLowerCase()).not.toContain("omo");
});
