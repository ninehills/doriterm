export { parseMcpGatewayConfig, type McpGatewayConfig, type McpGatewayDefaults } from "./config.ts";
export { createMcpGateway, type CreateMcpGatewayOptions, type McpGateway } from "./gateway.ts";
export {
  MCP_SERVER_INSTRUCTIONS,
  MCP_SKILL_MANUAL_MD,
  MCP_SKILL_PROMPTS,
  MCP_SKILL_PROMPT_NAME,
  MCP_SKILL_RESOURCES,
  MCP_SKILL_RESOURCE_URI,
  type McpPromptDefinition,
  type McpResourceDefinition,
} from "./mcp-guide.ts";
export {
  MCP_TOOL_DEFINITIONS,
  meshLineHostId,
  touchesState,
  type McpToolAnnotations,
  type McpToolDefinition,
} from "./mcp-tools.ts";
export { normalizeDeviceName, suggestDeviceName } from "./mesh-join.ts";
export { normalizeResource, validateRedirectUri } from "./oauth-register.ts";
