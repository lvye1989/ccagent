import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { estimateSystemPromptTokens, estimateToolDefinitionTokens } from "../utils/tokens.js";
import { isMcpToolName } from "../services/mcp/mcpStringUtils.js";
import { MCP_TOOL_SEARCH } from "../tools/mcpToolSearch.js";
import { getAutoCompactThreshold } from "./autoCompact.js";

const SCHEMA_MAPS = ["properties", "patternProperties", "definitions", "$defs", "dependentSchemas"] as const;
const SCHEMA_CHILDREN = ["items", "additionalItems", "additionalProperties", "unevaluatedProperties",
  "propertyNames", "contains", "not", "if", "then", "else", "allOf", "oneOf", "anyOf", "prefixItems"] as const;

function shortened(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const prefix = value.slice(0, limit - 1);
  const boundary = Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("\n"));
  return (boundary >= limit * 0.75 ? prefix.slice(0, boundary) : prefix).trimEnd() + "…";
}

function shortenSchemaDescriptions<T>(schema: T, limit: number): T {
  if (Array.isArray(schema)) return schema.map(child => shortenSchemaDescriptions(child, limit)) as T;
  if (!schema || typeof schema !== "object") return schema;
  const copy = { ...schema as Record<string, unknown> };
  if (!limit) delete copy.description;
  else if (typeof copy.description === "string") copy.description = shortened(copy.description, limit);
  delete copy.examples;
  for (const key of SCHEMA_CHILDREN) {
    if (Object.hasOwn(copy, key)) copy[key] = shortenSchemaDescriptions(copy[key], limit);
  }
  for (const key of SCHEMA_MAPS) {
    const children = copy[key];
    if (children && typeof children === "object" && !Array.isArray(children)) {
      copy[key] = Object.fromEntries(Object.entries(children).map(([name, child]) => [name, shortenSchemaDescriptions(child, limit)]));
    }
  }
  return copy as T;
}

function shortenToolDefinitions(tools: Tool[], toolLimit: number, propertyLimit: number, preserveDiscoveredMcp = false): Tool[] {
  return tools.map(tool => preserveDiscoveredMcp && isMcpToolName(tool.name) ? tool : ({
    ...tool,
    ...(tool.description === undefined ? {} : { description: shortened(tool.description, toolLimit) }),
    input_schema: shortenSchemaDescriptions(tool.input_schema, propertyLimit),
  }));
}

/** Keep the same tools and validation schema while freeing room for history on small models. */
export function fitToolDefinitionsToContext(
  tools: Tool[], systemPrompt: string | undefined, model: string, contextWindow: number,
): Tool[] {
  if (!tools.length) return tools;
  const systemTokens = systemPrompt ? estimateSystemPromptTokens(systemPrompt) : 0;
  const prefixBudget = Math.floor(getAutoCompactThreshold(model, contextWindow) * 0.75);
  if (systemTokens + estimateToolDefinitionTokens(tools) <= prefixBudget) return tools;
  const preserveDiscoveredMcp = tools.some(tool => tool.name === MCP_TOOL_SEARCH) && tools.some(tool => isMcpToolName(tool.name));
  const condensed = shortenToolDefinitions(tools, 200, 120, preserveDiscoveredMcp);
  if (systemTokens + estimateToolDefinitionTokens(condensed) <= prefixBudget) return condensed;
  if (preserveDiscoveredMcp) {
    const compactBuiltins = shortenToolDefinitions(tools, 96, 0, true);
    if (systemTokens + estimateToolDefinitionTokens(compactBuiltins) <= prefixBudget) return compactBuiltins;
  }
  return shortenToolDefinitions(tools, 96, 0);
}
