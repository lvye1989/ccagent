import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages.js";
import { isMcpToolName, parseMcpToolName } from "../services/mcp/mcpStringUtils.js";
import type { Tool } from "./Tool.js";

export const MCP_TOOL_SEARCH = "SearchMcpTools";
export type McpSearchEntry = Pick<Anthropic.Tool, "name" | "description">;
const MAX_MATCHES = 3;
const MAX_ACTIVE_TOOLS = 6;
const MAX_SERVERS_SHOWN = 12;
const MAX_QUERY_LENGTH = 160;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function serverNames(catalog: readonly McpSearchEntry[]): string[] {
  return [...new Set(catalog.flatMap(tool => parseMcpToolName(tool.name)?.serverName ?? []))]
    .sort().slice(0, MAX_SERVERS_SHOWN);
}

function searchCatalog(catalog: readonly McpSearchEntry[], query: string): McpSearchEntry[] {
  const search = normalize(query);
  if (!search) return [];
  const exact = catalog.find(tool => normalize(tool.name) === search);
  if (exact) return [exact];
  const words = [...new Set(search.split(" "))];
  return catalog.map(tool => {
    const parsed = parseMcpToolName(tool.name);
    const server = normalize(parsed?.serverName ?? "");
    const shortName = normalize(parsed?.toolName ?? "");
    const description = normalize(tool.description ?? "");
    const score = words.reduce((total, word) => total +
      (shortName.includes(word) ? 5 : server.includes(word) ? 4 : description.includes(word) ? 1 : 0), 0);
    const exact = shortName === search ? 100 : 0;
    return { tool, score: exact + score };
  }).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, MAX_MATCHES).map(item => item.tool);
}

export function createMcpToolSearchTool(isEnabled: () => boolean): Tool {
  return {
    name: MCP_TOOL_SEARCH,
    description: "Search MCP plugins by name or capability. Call a matched tool on the next step.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: MAX_QUERY_LENGTH } },
      required: ["query"],
      additionalProperties: false,
    },
    isEnabled,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    async call(input, context) {
      if (typeof input.query !== "string" || !input.query.trim() || input.query.length > MAX_QUERY_LENGTH) {
        return { isError: true, content: "Provide a short plugin name or capability as query." };
      }
      const catalog = context.mcpToolSearchCatalog ?? [];
      const matches = searchCatalog(catalog, input.query).map(tool => tool.name);
      return { content: JSON.stringify(matches.length
        ? { mcpToolMatches: matches, next: "Discovery finished. To perform the requested operation, emit a tool call now for the exact matched name. The operation result comes from that call." }
        : { mcpToolMatches: [], servers: serverNames(catalog), next: "Try a server name or a shorter capability." }) };
    },
  };
}

/** Recover only successful discovery calls still present in this conversation. */
function activeTools(messages: readonly MessageParam[], available: ReadonlySet<string>) {
  const names = new Set<string>();
  let justDiscovered = false;
  for (let i = messages.length - 1; i > 0; i--) {
    const result = messages[i]!;
    const request = messages[i - 1]!;
    if (result.role !== "user" || !Array.isArray(result.content) ||
        request.role !== "assistant" || !Array.isArray(request.content)) continue;
    const searches = new Set(request.content.flatMap(block =>
      block.type === "tool_use" && block.name === MCP_TOOL_SEARCH ? [block.id] : []));
    if (!searches.size) continue;
    for (const block of [...result.content].reverse()) {
      if (block.type !== "tool_result" || block.is_error || !searches.has(block.tool_use_id) || typeof block.content !== "string") continue;
      // Hooks may add text around the discovery tool's single-line JSON.
      const line = block.content.split("\n").find(text => text.startsWith('{"mcpToolMatches":'));
      if (!line) continue;
      try {
        const matched: unknown = JSON.parse(line).mcpToolMatches;
        if (!Array.isArray(matched)) continue;
        for (const name of matched.slice(0, MAX_MATCHES)) {
          if (typeof name !== "string" || !available.has(name)) continue;
          names.add(name);
          if (i === messages.length - 1) justDiscovered = true;
          if (names.size >= MAX_ACTIVE_TOOLS) return { names, justDiscovered };
        }
      } catch { /* Treat malformed historical output as no discovery. */ }
    }
  }
  return { names, justDiscovered };
}

/** Keep explicitly scoped callers without a search tool on their existing menu. */
export function deferMcpToolDefinitions(tools: Anthropic.Tool[], messages: readonly MessageParam[]): Anthropic.Tool[] {
  if (!tools.some(tool => tool.name === MCP_TOOL_SEARCH)) return tools;
  const catalog = tools.filter(tool => isMcpToolName(tool.name));
  if (!catalog.length) return tools.filter(tool => tool.name !== MCP_TOOL_SEARCH);
  const { names, justDiscovered } = activeTools(messages, new Set(catalog.map(tool => tool.name)));
  const servers = serverNames(catalog).join(", ").slice(0, 360);
  const builtins = tools.filter(tool => !isMcpToolName(tool.name))
    .map(tool => tool.name === MCP_TOOL_SEARCH && servers
      ? { ...tool, description: (tool.description ?? "") + " Servers include: " + servers + "." }
      : tool);
  const loaded = catalog.filter(tool => names.has(tool.name));
  return justDiscovered ? [...loaded, ...builtins] : [...builtins, ...loaded];
}

export function mcpDiscoveryInstruction(tools: Anthropic.Tool[], messages: readonly MessageParam[]): string | undefined {
  if (!tools.some(tool => tool.name === MCP_TOOL_SEARCH)) return undefined;
  const available = new Set(tools.filter(tool => isMcpToolName(tool.name)).map(tool => tool.name));
  if (!available.size) return undefined;
  const { names, justDiscovered } = activeTools(messages.slice(-2), available);
  if (justDiscovered) {
    return "MCP discovery found " + [...names].join(", ") +
      ". When the user requests an operation, make the corresponding tool call now and base the reply on its result. For availability questions, report the discovery result.";
  }
}
