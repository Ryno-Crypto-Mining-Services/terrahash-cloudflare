/**
 * Local MCP handshake responses for unpaid free methods.
 *
 * initialize, ping, tools/list, and notifications/initialized are answered
 * by this Worker. They must not mint the shared Keycloak credential or
 * forward to the registry (AppSec TA-303).
 */

import snapshot from "../fixtures/mcp/btc-insights-tools.json";
import { jsonResponse } from "./response";
import { MCP_PROTOCOL_VERSION } from "./upstream/mcp-session";

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/** Checked-in btc-insights tool definitions used by local tools/list. */
export const BTC_INSIGHTS_TOOL_SNAPSHOT: readonly McpToolDefinition[] =
  snapshot.tools as McpToolDefinition[];

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  MCP_PROTOCOL_VERSION,
]);

export function negotiateProtocolVersion(
  body: Record<string, unknown>,
): string {
  const params = body.params;
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return MCP_PROTOCOL_VERSION;
  }
  const requested = (params as Record<string, unknown>).protocolVersion;
  if (
    typeof requested === "string" &&
    SUPPORTED_PROTOCOL_VERSIONS.has(requested.trim())
  ) {
    return requested.trim();
  }
  return MCP_PROTOCOL_VERSION;
}

export function toolsForAllowlist(
  allowedTools: readonly string[] | undefined,
): McpToolDefinition[] {
  if (!allowedTools || allowedTools.length === 0) {
    return [];
  }
  const allowed = new Set(allowedTools);
  return BTC_INSIGHTS_TOOL_SNAPSHOT.filter((tool) => allowed.has(tool.name));
}

function jsonRpcResult(
  id: unknown,
  result: unknown,
  requestId: string,
): Response {
  return jsonResponse(
    {
      jsonrpc: "2.0",
      id: id === undefined ? null : id,
      result,
    },
    200,
    requestId,
  );
}

/**
 * Answer a free MCP method locally. Returns null when the method is not a
 * locally answered handshake method.
 */
export function localFreeMcpResponse(input: {
  method: string;
  body: Record<string, unknown>;
  allowedTools: readonly string[] | undefined;
  requestId: string;
}): Response | null {
  const id = input.body.id;
  switch (input.method) {
    case "initialize":
      return jsonRpcResult(
        id,
        {
          protocolVersion: negotiateProtocolVersion(input.body),
          capabilities: { tools: {} },
          serverInfo: { name: "terrahash-x402-gateway", version: "1" },
        },
        input.requestId,
      );
    case "ping":
      return jsonRpcResult(id, {}, input.requestId);
    case "tools/list":
      return jsonRpcResult(
        id,
        { tools: toolsForAllowlist(input.allowedTools) },
        input.requestId,
      );
    case "notifications/initialized": {
      const response = jsonResponse({}, 202, input.requestId);
      return new Response(null, {
        status: 202,
        headers: response.headers,
      });
    }
    default:
      return null;
  }
}
