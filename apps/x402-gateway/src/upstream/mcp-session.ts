/**
 * Ephemeral MCP Streamable HTTP session priming for registry forwards.
 *
 * Public clients never receive or supply `mcp-session-id` (stripped both ways
 * under the shared Keycloak machine credential). FastMCP btc-insights still
 * runs session-bearing HTTP, so a bare paid `tools/call` returns 400 after
 * settle unless the Worker opens an upstream session for that hop only.
 *
 * Handshake hops (initialize / notifications/initialized) must NOT carry
 * X-TerraHash-Payment-Context: that header's jti is single-use for registry
 * consumers (see createJtiReplayGuard). Payment context stays on tools/call
 * only. Layer B meters entitlement via the session call-cap (increment after
 * a successful tools/call forward), not by counting registry handshake hops.
 * An in-tree mcp-gateway-registry jti verifier is out of scope for this Worker;
 * the Worker-published durable-jti contract is the binding surface here.
 */

import { parseJsonRpcBody } from "../mcp-method";
import {
  REGISTRY_UPSTREAM_ACCEPT,
  REQUEST_ID_HEADER,
  SIGNED_PAYMENT_HEADER,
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

/**
 * Prefer Mcp-Method header; if absent, read JSON-RPC body.method from a clone
 * so the original request body remains readable for the tools/call forward.
 */
export async function resolveMcpMethodForPrime(
  request: Request,
): Promise<string | null> {
  const header = request.headers.get("Mcp-Method")?.trim() ?? "";
  if (header.length > 0) {
    return header;
  }
  try {
    const raw: unknown = await request.clone().json();
    const parsed = parseJsonRpcBody(raw);
    return parsed.ok ? parsed.method : null;
  } catch {
    return null;
  }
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
  /** Overall deadline for initialize + initialized (shared with tools/call). */
  signal: AbortSignal;
};

export type McpSessionTeardownDeps = {
  fetchImpl: typeof fetch;
  targetUrl: string;
  baseHeaders: Headers;
  sessionId: string;
  signal: AbortSignal;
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

/**
 * Build registry hop headers. Handshake hops strip payment context so a
 * durable jti replay guard does not reject the paid tools/call.
 */
export function registryHopHeaders(
  base: Headers,
  mcpMethod: string,
  options?: { sessionId?: string; includePayment?: boolean },
): Headers {
  const headers = new Headers(base);
  headers.set("Accept", REGISTRY_UPSTREAM_ACCEPT);
  headers.set("content-type", "application/json");
  headers.set("Mcp-Method", mcpMethod);
  if (options?.includePayment === false) {
    headers.delete(SIGNED_PAYMENT_HEADER);
  }
  const sessionId = options?.sessionId;
  if (sessionId) {
    headers.set(SESSION_HEADER, sessionId);
  } else {
    headers.delete(SESSION_HEADER);
  }
  return headers;
}

async function postJson(
  deps: Pick<McpSessionPrimeDeps, "fetchImpl" | "targetUrl" | "signal">,
  headers: Headers,
  body: string,
): Promise<Response> {
  return deps.fetchImpl(deps.targetUrl, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: deps.signal,
  });
}

/**
 * Open a one-hop upstream MCP session: initialize → notifications/initialized.
 * Caller attaches the returned id to the subsequent tools/call only.
 */
export async function primeRegistryMcpSession(
  deps: McpSessionPrimeDeps,
): Promise<McpSessionPrimeResult> {
  if (deps.signal.aborted) {
    return {
      ok: false,
      status: 502,
      message: "MCP session prime aborted by overall deadline.",
    };
  }

  let initResponse: Response;
  try {
    initResponse = await postJson(
      deps,
      registryHopHeaders(deps.baseHeaders, "initialize", {
        includePayment: false,
      }),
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
      registryHopHeaders(deps.baseHeaders, "notifications/initialized", {
        sessionId,
        includePayment: false,
      }),
      jsonRpcInitializedBody(),
    );
  } catch {
    // Session id was issued — tear down even when initialized throws/aborts.
    // Dedicated teardown deadline so an exhausted overall signal cannot skip DELETE.
    await teardownRegistryMcpSession({
      fetchImpl: deps.fetchImpl,
      targetUrl: deps.targetUrl,
      baseHeaders: deps.baseHeaders,
      sessionId,
      signal: AbortSignal.timeout(2_000),
    });
    return {
      ok: false,
      status: 502,
      message: "MCP initialized notification upstream unavailable.",
    };
  }

  cancelUpstreamBody(readyResponse);
  // notifications/initialized is often 202/204/200; treat only hard failures.
  if (readyResponse.status >= 400) {
    await teardownRegistryMcpSession({
      fetchImpl: deps.fetchImpl,
      targetUrl: deps.targetUrl,
      baseHeaders: deps.baseHeaders,
      sessionId,
      signal: AbortSignal.timeout(2_000),
    });
    return {
      ok: false,
      status: readyResponse.status,
      message: "MCP initialized notification rejected by upstream.",
    };
  }

  return { ok: true, sessionId };
}

/**
 * Best-effort Streamable HTTP session DELETE. Failures are ignored by caller.
 */
export async function teardownRegistryMcpSession(
  deps: McpSessionTeardownDeps,
): Promise<void> {
  if (deps.signal.aborted) {
    return;
  }
  const headers = registryHopHeaders(deps.baseHeaders, "tools/call", {
    sessionId: deps.sessionId,
    includePayment: false,
  });
  headers.delete("Mcp-Method");
  headers.delete("content-type");
  try {
    const response = await deps.fetchImpl(deps.targetUrl, {
      method: "DELETE",
      headers,
      redirect: "manual",
      signal: deps.signal,
    });
    cancelUpstreamBody(response);
  } catch {
    // Best-effort only.
  }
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
