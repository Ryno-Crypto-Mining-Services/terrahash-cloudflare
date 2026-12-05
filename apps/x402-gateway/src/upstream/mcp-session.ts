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
import { markWorkerAuthoredUpstreamError } from "./types";

/**
 * Offered MCP protocol pin (Autopilot / btc-insights artifacts advertise
 * `2025-06-18`). ADR-x402-registry-gateway-mvp §(g) leaves a possible move to
 * `2026-07-28` open; until that pin changes upstream we offer 2025-06-18 and
 * then attach whatever `result.protocolVersion` initialize returns.
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** MCP Streamable HTTP protocol versions are ISO calendar dates (YYYY-MM-DD). */
const MCP_PROTOCOL_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;

const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_VERSION_HEADER = "MCP-Protocol-Version";

/**
 * Accept only header-safe date-form protocol versions. Invalid negotiate
 * strings (CRLF / NUL / free text) must not reach Headers.set after prime —
 * that throw orphans the upstream session without DELETE (AppSec L3).
 */
export function normalizeMcpProtocolVersion(value: string | undefined): string {
  if (!value) {
    return MCP_PROTOCOL_VERSION;
  }
  const trimmed = value.trim();
  if (!MCP_PROTOCOL_VERSION_RE.test(trimmed)) {
    return MCP_PROTOCOL_VERSION;
  }
  return trimmed;
}

/** Body-framing headers must not be cloned onto differently sized hop bodies. */
const BODY_FRAMING_HEADERS = [
  "content-length",
  "transfer-encoding",
  "content-encoding",
] as const;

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

export type McpSessionPrimeOk = {
  ok: true;
  sessionId: string;
  /** Negotiated (or offered) Streamable HTTP protocol version. */
  protocolVersion: string;
};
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
  /** Dedicated DELETE deadline (matches RegistryGatewayForwarder.teardownTimeoutMs). */
  teardownTimeoutMs?: number;
  /**
   * When set (Worker `ctx.waitUntil`), prime-failure DELETE is scheduled in
   * the background so the paid 502 is not delayed by a slow teardown.
   */
  scheduleBackground?: (work: Promise<unknown>) => void;
};

export type McpSessionTeardownDeps = {
  fetchImpl: typeof fetch;
  targetUrl: string;
  baseHeaders: Headers;
  sessionId: string;
  signal: AbortSignal;
  protocolVersion?: string;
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
 * durable jti replay guard does not reject the paid tools/call. Always strip
 * body-framing metadata so each hop's Content-Length matches its new body.
 */
export function registryHopHeaders(
  base: Headers,
  mcpMethod: string,
  options?: {
    sessionId?: string;
    includePayment?: boolean;
    protocolVersion?: string;
  },
): Headers {
  const headers = new Headers(base);
  for (const name of BODY_FRAMING_HEADERS) {
    headers.delete(name);
  }
  // Workers ignore outbound Connection/Keep-Alive; never forward them.
  headers.delete("connection");
  headers.delete("keep-alive");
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
  if (options?.protocolVersion) {
    headers.set(
      PROTOCOL_VERSION_HEADER,
      normalizeMcpProtocolVersion(options.protocolVersion),
    );
  } else {
    headers.delete(PROTOCOL_VERSION_HEADER);
  }
  return headers;
}

/** Safe, fixed-string class for ops logs — never echo error.message (URLs/tokens). */
export type PrimeFetchErrorClass =
  "AbortError" | "TypeError" | "Error" | "unknown";

/**
 * Classify a prime-hop fetch throw. `AbortSignal.timeout` rejects with
 * `TimeoutError` (not `AbortError`); both are deadline aborts and must not be
 * reported as upstream unavailable.
 */
export function classifyPrimeFetchError(err: unknown): PrimeFetchErrorClass {
  if (err && typeof err === "object" && "name" in err) {
    const name = String((err as { name?: unknown }).name);
    if (name === "AbortError" || name === "TimeoutError") {
      return "AbortError";
    }
    if (name === "TypeError") {
      return "TypeError";
    }
    if (name === "Error") {
      return "Error";
    }
  }
  return "unknown";
}

/** True when the overall prime deadline fired (name and/or signal.aborted). */
export function isPrimeDeadlineAbort(
  err: unknown,
  signal: AbortSignal,
): boolean {
  return signal.aborted || classifyPrimeFetchError(err) === "AbortError";
}

function parseNegotiatedProtocolVersion(body: unknown): string | undefined {
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const result = (body as { result?: { protocolVersion?: unknown } }).result;
  const version = result?.protocolVersion;
  if (typeof version !== "string") {
    return undefined;
  }
  const normalized = normalizeMcpProtocolVersion(version);
  // Reject garbage that only survived via fallback equality to the pin when
  // the raw string was non-empty but invalid — still return the pin.
  return normalized;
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

async function runPrimeTeardown(
  deps: McpSessionPrimeDeps,
  sessionId: string,
  protocolVersion: string,
): Promise<void> {
  const work = teardownRegistryMcpSession({
    fetchImpl: deps.fetchImpl,
    targetUrl: deps.targetUrl,
    baseHeaders: deps.baseHeaders,
    sessionId,
    signal: AbortSignal.timeout(deps.teardownTimeoutMs ?? 2_000),
    protocolVersion,
  });
  const schedule = deps.scheduleBackground;
  if (schedule) {
    try {
      schedule(work);
    } catch {
      void work;
    }
    return;
  }
  await work;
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

  const initHeaders = registryHopHeaders(deps.baseHeaders, "initialize", {
    includePayment: false,
  });
  const initBody = jsonRpcInitializeBody();
  let initResponse: Response;
  try {
    initResponse = await postJson(deps, initHeaders, initBody);
  } catch (firstErr) {
    if (isPrimeDeadlineAbort(firstErr, deps.signal)) {
      return {
        ok: false,
        status: 502,
        message: "MCP session prime aborted by overall deadline.",
      };
    }
    const firstClass = classifyPrimeFetchError(firstErr);
    // Retry ONLY transport TypeError (same-host pool / fetch throw after
    // CDP idle). Other classes must not issue a second initialize. Residual
    // orphan risk: a TypeError after upstream accepted initialize can leave
    // an untracked session (no mcp-session-id to DELETE). Bound: at most one
    // retry. Primary mitigation is Keycloak forceRefresh remint immediately
    // before prime (Workers ignore outbound Connection); log for ops.
    if (firstClass !== "TypeError") {
      console.warn(
        `[x402-mcp-prime] event=prime_fetch_throw request_id=${deps.requestId} stage=initialize error_class=${firstClass} retried=0`,
      );
      return {
        ok: false,
        status: 502,
        message: "MCP initialize upstream unavailable.",
      };
    }
    console.warn(
      `[x402-mcp-prime] event=prime_initialize_retry request_id=${deps.requestId} error_class=TypeError orphan_session_risk=1`,
    );
    try {
      initResponse = await postJson(
        deps,
        registryHopHeaders(deps.baseHeaders, "initialize", {
          includePayment: false,
        }),
        initBody,
      );
    } catch (retryErr) {
      const errorClass = classifyPrimeFetchError(retryErr);
      console.warn(
        `[x402-mcp-prime] event=prime_fetch_throw request_id=${deps.requestId} stage=initialize error_class=${errorClass} retried=1 orphan_session_risk=1`,
      );
      return {
        ok: false,
        status: 502,
        message: isPrimeDeadlineAbort(retryErr, deps.signal)
          ? "MCP session prime aborted by overall deadline."
          : "MCP initialize upstream unavailable.",
      };
    }
  }

  const sessionId = initResponse.headers.get(SESSION_HEADER)?.trim() ?? "";
  let protocolVersion = MCP_PROTOCOL_VERSION;
  try {
    const initJson: unknown = await initResponse.clone().json();
    protocolVersion = normalizeMcpProtocolVersion(
      parseNegotiatedProtocolVersion(initJson),
    );
  } catch {
    // Keep offered pin when initialize body is non-JSON.
  }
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
        protocolVersion,
      }),
      jsonRpcInitializedBody(),
    );
  } catch (err) {
    // Session id was issued — tear down even when initialized throws/aborts.
    const errorClass = classifyPrimeFetchError(err);
    console.warn(
      `[x402-mcp-prime] event=prime_fetch_throw request_id=${deps.requestId} stage=initialized error_class=${errorClass} retried=0`,
    );
    await runPrimeTeardown(deps, sessionId, protocolVersion);
    return {
      ok: false,
      status: 502,
      message: isPrimeDeadlineAbort(err, deps.signal)
        ? "MCP session prime aborted by overall deadline."
        : "MCP initialized notification upstream unavailable.",
    };
  }

  cancelUpstreamBody(readyResponse);
  // notifications/initialized is often 202/204/200; treat only hard failures.
  if (readyResponse.status >= 400) {
    await runPrimeTeardown(deps, sessionId, protocolVersion);
    return {
      ok: false,
      status: readyResponse.status,
      message: "MCP initialized notification rejected by upstream.",
    };
  }

  return { ok: true, sessionId, protocolVersion };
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
    protocolVersion: normalizeMcpProtocolVersion(deps.protocolVersion),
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
  // Fixed-string reason only (never upstream body / status echo).
  console.warn(
    `[x402-mcp-prime] event=prime_failed request_id=${requestId} reason=${result.message}`,
  );
  return markWorkerAuthoredUpstreamError(
    new Response(
      JSON.stringify({
        error: "upstream_error",
        upstream_stage: "mcp_session_prime",
        reason: result.message,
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
    ),
  );
}
