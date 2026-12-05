/**
 * Ephemeral MCP Streamable HTTP session priming for registry forwards.
 *
 * Public clients never receive or supply `mcp-session-id` (stripped both ways
 * under the shared Keycloak machine credential). FastMCP btc-insights still
 * runs session-bearing HTTP, so a bare paid `tools/call` returns 400 after
 * settle unless the Worker opens an upstream session for that hop only.
 */

import {
  REGISTRY_UPSTREAM_ACCEPT,
  REQUEST_ID_HEADER,
  cancelUpstreamBody,
} from "./headers";

/** MCP protocol pin used by Autopilot / btc-insights integration tests. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

const SESSION_HEADER = "mcp-session-id";

/**
 * Paid Gate 2 settle and Layer B reuse both forward `tools/call` without a
 * client MCP session. Only that method is primed today.
 */
export function shouldPrimeMcpSession(
  kind: string,
  mcpMethod: string | null,
): boolean {
  return kind === "mcp" && (mcpMethod?.trim() ?? "") === "tools/call";
}

export type McpSessionPrimeOk = { ok: true; sessionId: string };
export type McpSessionPrimeErr = {
  ok: false;
  status: number;
  message: string;
};
export type McpSessionPrimeResult = McpSessionPrimeOk | McpSessionPrimeErr;

export type McpSessionPrimeDeps = {
  fetchImpl: typeof fetch;
  targetUrl: string;
  /** Headers already rewritten for registry (Accept, Authorization, …). */
  baseHeaders: Headers;
  requestId: string;
  timeoutMs: number;
};

function jsonRpcInitializeBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: "x402-mcp-init",
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "terrahash-x402-gateway", version: "1" },
    },
  });
}

function jsonRpcInitializedBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
}

function registryHeaders(
  base: Headers,
  mcpMethod: string,
  sessionId?: string,
): Headers {
  const headers = new Headers(base);
  headers.set("Accept", REGISTRY_UPSTREAM_ACCEPT);
  headers.set("content-type", "application/json");
  headers.set("Mcp-Method", mcpMethod);
  if (sessionId) {
    headers.set(SESSION_HEADER, sessionId);
  } else {
    headers.delete(SESSION_HEADER);
  }
  return headers;
}

async function postJson(
  deps: McpSessionPrimeDeps,
  headers: Headers,
  body: string,
): Promise<Response> {
  return deps.fetchImpl(deps.targetUrl, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(deps.timeoutMs),
  });
}

/**
 * Open a one-hop upstream MCP session: initialize → notifications/initialized.
 * Caller attaches the returned id to the subsequent tools/call only.
 */
export async function primeRegistryMcpSession(
  deps: McpSessionPrimeDeps,
): Promise<McpSessionPrimeResult> {
  let initResponse: Response;
  try {
    initResponse = await postJson(
      deps,
      registryHeaders(deps.baseHeaders, "initialize"),
      jsonRpcInitializeBody(),
    );
  } catch {
    return {
      ok: false,
      status: 502,
      message: "MCP initialize upstream unavailable.",
    };
  }

  const sessionId = initResponse.headers.get(SESSION_HEADER)?.trim() ?? "";
  cancelUpstreamBody(initResponse);

  if (initResponse.status >= 400 || sessionId.length === 0) {
    return {
      ok: false,
      status: initResponse.status >= 400 ? initResponse.status : 502,
      message:
        sessionId.length === 0
          ? "MCP initialize did not return mcp-session-id."
          : "MCP initialize rejected by upstream.",
    };
  }

  let readyResponse: Response;
  try {
    readyResponse = await postJson(
      deps,
      registryHeaders(deps.baseHeaders, "notifications/initialized", sessionId),
      jsonRpcInitializedBody(),
    );
  } catch {
    return {
      ok: false,
      status: 502,
      message: "MCP initialized notification upstream unavailable.",
    };
  }

  cancelUpstreamBody(readyResponse);
  // notifications/initialized is often 202/204/200; treat only hard failures.
  if (readyResponse.status >= 400) {
    return {
      ok: false,
      status: readyResponse.status,
      message: "MCP initialized notification rejected by upstream.",
    };
  }

  return { ok: true, sessionId };
}

export function mcpSessionPrimeFailureResponse(
  result: McpSessionPrimeErr,
  requestId: string,
): Response {
  void result.status;
  return new Response(
    JSON.stringify({
      error: "upstream_error",
      message: result.message,
    }),
    {
      // Normalize like other registry/MCP failures — session-handler maps
      // ≥400 to paid 502 + session_issued after grant.
      status: 502,
      headers: {
        "content-type": "application/json",
        [REQUEST_ID_HEADER]: requestId,
      },
    },
  );
}
