/**
 * Local unpaid MCP handshake answers (TA-303).
 *
 * Overlay (`allowFreeForward=false`) must never mint Keycloak or proxy to the
 * registry on shared service credentials. Stock MCP clients still need
 * initialize / tools/list / ping / notifications/initialized / server/discover
 * before they can issue a paid tools/call. Answer those methods from a
 * checked-in snapshot.
 *
 * `server/discover` (MCP 2026-07-28) returns DiscoverResult: supported
 * versions, the tools capability, and server identity. It does not list
 * tools. Tool definitions stay on `tools/list`. @x402/mcp does not attach
 * payment or bazaar metadata to that list; payment is the unpaid
 * `tools/call` result.
 */

import {
  BTC_INSIGHTS_TOOLS,
  publishedMcpTool,
  type BtcInsightsTool,
  type PublishedMcpTool,
} from "./btc-insights-tools";
import {
  MCP_PROTOCOL_VERSION,
  normalizeMcpProtocolVersion,
} from "./upstream/mcp-session";
import { jsonResponse } from "./response";

export type FreeMcpMethod =
  | "initialize"
  | "ping"
  | "tools/list"
  | "notifications/initialized"
  | "server/discover";

/** Modern MCP revision that requires `server/discover`. */
export const MCP_DISCOVER_PROTOCOL_VERSION = "2026-07-28";

/** Synced catalog row, including the example used by Bazaar. */
export type McpToolDefinition = BtcInsightsTool;

export const BTC_INSIGHTS_TOOL_SNAPSHOT: readonly McpToolDefinition[] =
  BTC_INSIGHTS_TOOLS;

export const FREE_MCP_SERVER_INFO = {
  name: "terrahash-x402-gateway",
  version: "1",
} as const;

function jsonRpcId(body: Record<string, unknown>): unknown {
  return "id" in body ? body.id : null;
}

function jsonRpcResult(
  body: Record<string, unknown>,
  result: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: jsonRpcId(body),
    result,
  };
}

export function negotiatedProtocolVersion(
  body: Record<string, unknown>,
): string {
  const params = body.params;
  if (params !== null && typeof params === "object" && !Array.isArray(params)) {
    const version = (params as Record<string, unknown>).protocolVersion;
    if (typeof version === "string") {
      return normalizeMcpProtocolVersion(version);
    }
  }
  return MCP_PROTOCOL_VERSION;
}

export function initializeResult(
  body: Record<string, unknown>,
): Record<string, unknown> {
  return {
    protocolVersion: negotiatedProtocolVersion(body),
    capabilities: { tools: {} },
    serverInfo: { ...FREE_MCP_SERVER_INFO },
  };
}

/**
 * MCP 2026-07-28 DiscoverResult.
 * `capabilities.tools` is the tools capability (`{}`), not the tool catalog.
 *
 * Only `btc-insights` lists `2026-07-28`. That route's unpaid handshake is
 * answered here, and the Bazaar indexer opens with that version. Other rows
 * list the legacy pin only, so a client is not told to continue in a version
 * this route does not implement.
 */
export function discoverResult(slug?: string): Record<string, unknown> {
  const btcInsights = slug === "btc-insights";
  return {
    resultType: "complete",
    supportedVersions: btcInsights
      ? [MCP_DISCOVER_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION]
      : [MCP_PROTOCOL_VERSION],
    capabilities: { tools: {} },
    _meta: {
      "io.modelcontextprotocol/serverInfo": { ...FREE_MCP_SERVER_INFO },
    },
    instructions: btcInsights
      ? "Read-only Bitcoin mining metrics. server/discover, initialize, ping, and tools/list are unpaid. tools/call is paid."
      : "initialize, ping, and tools/list are unpaid. tools/call is paid.",
    ttlMs: 3_600_000,
    cacheScope: "public",
  };
}

export function filterToolsSnapshot(
  allowedTools: readonly string[] | undefined,
): PublishedMcpTool[] {
  if (!allowedTools || allowedTools.length === 0) {
    return [];
  }
  const byName = new Map(
    BTC_INSIGHTS_TOOL_SNAPSHOT.map((tool) => [tool.name, tool] as const),
  );
  const tools: PublishedMcpTool[] = [];
  for (const name of allowedTools) {
    const tool = byName.get(name);
    if (tool) {
      tools.push(publishedMcpTool(tool));
    }
  }
  return tools;
}

/** 202 with an empty body for MCP notifications (no JSON-RPC result). */
export function emptyAcceptedResponse(requestId: string): Response {
  const headers = new Headers();
  headers.set("X-Request-ID", requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response("", {
    status: 202,
    headers,
  });
}

/**
 * Local JSON-RPC answer for unpaid free MCP methods. Never sets
 * `Mcp-Session-Id`. Always `Content-Type: application/json`.
 */
export function localFreeMcpResponse(input: {
  method: FreeMcpMethod;
  body: Record<string, unknown>;
  allowedTools: readonly string[] | undefined;
  requestId: string;
  slug?: string;
}): Response {
  switch (input.method) {
    case "initialize":
      return jsonResponse(
        jsonRpcResult(input.body, initializeResult(input.body)),
        200,
        input.requestId,
      );
    case "ping":
      return jsonResponse(jsonRpcResult(input.body, {}), 200, input.requestId);
    case "tools/list": {
      const tools = filterToolsSnapshot(input.allowedTools);
      // btc-insights advertises 2026-07-28, so its list result includes the
      // modern cache fields. Other rows stay the legacy `{ tools }` object.
      const result =
        input.slug === "btc-insights"
          ? {
              resultType: "complete",
              tools,
              ttlMs: 3_600_000,
              cacheScope: "public",
            }
          : { tools };
      return jsonResponse(
        jsonRpcResult(input.body, result),
        200,
        input.requestId,
      );
    }
    case "notifications/initialized":
      return emptyAcceptedResponse(input.requestId);
    case "server/discover":
      return jsonResponse(
        jsonRpcResult(input.body, discoverResult(input.slug)),
        200,
        input.requestId,
      );
    default: {
      const exhaustive: never = input.method;
      return jsonResponse(
        { error: "method_not_supported", method: exhaustive },
        400,
        input.requestId,
      );
    }
  }
}

export function isFreeMcpMethod(method: string): method is FreeMcpMethod {
  return (
    method === "initialize" ||
    method === "ping" ||
    method === "tools/list" ||
    method === "notifications/initialized" ||
    method === "server/discover"
  );
}
