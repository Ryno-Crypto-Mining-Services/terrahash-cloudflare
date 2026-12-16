/**
 * Classify MCP / A2A JSON-RPC methods for free vs session-opening paths.
 *
 * Free methods bypass payment but stay rate-limited and use the service
 * credential. Mcp-Method header must match JSON-RPC body.method.
 * Tool names are not used for Exact pricing. For `kind=mcp`, `tools/call`
 * requires a configured `allowedTools` entry and matching `params.name`
 * before any 402 (see tool-allowlist.ts). Agent rows may omit the list.
 */

export type MethodClass =
  | { kind: "free"; method: string }
  | { kind: "session_opening"; method: string }
  | { kind: "session_continuing"; method: string }
  | { kind: "reject"; reason: string };

/**
 * Unpaid free methods are discovery/handshake only. They must not act on
 * shared Keycloak MCP/A2A session state (no cancel/progress/task poll).
 * `notifications/initialized` is the only free notification; cancel/progress
 * and unknown `notifications/*` require Layer B (session_continuing).
 */
const FREE_MCP = new Set([
  "initialize",
  "ping",
  "tools/list",
  "notifications/initialized",
]);

/**
 * MCP 2026-07-28 discovery. Free on `kind=mcp` only. A2A rows must not
 * receive the MCP DiscoverResult or skip the session path for this method.
 */
const MCP_ONLY_FREE = new Set(["server/discover"]);

/**
 * A2A task get/poll/cancel and other non-opening methods require a valid
 * Layer B JWT (session_continuing). Payment alone must not open a grant
 * on these methods — see session-handler.
 */
const SESSION_OPENING = new Set([
  "tools/call",
  "message/send",
  "tasks/send",
  "tasks/sendSubscribe",
]);

export type JsonRpcShape =
  | { ok: true; method: string; isBatch: false; body: Record<string, unknown> }
  | { ok: false; reason: string; isBatch?: boolean };

export function parseJsonRpcBody(raw: unknown): JsonRpcShape {
  if (Array.isArray(raw)) {
    return { ok: false, reason: "jsonrpc_batch_rejected", isBatch: true };
  }
  if (raw === null || typeof raw !== "object") {
    return { ok: false, reason: "invalid_jsonrpc_body" };
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.method !== "string" || body.method.trim().length === 0) {
    return { ok: false, reason: "missing_jsonrpc_method" };
  }
  return { ok: true, method: body.method.trim(), isBatch: false, body };
}

export function classifyMethod(
  method: string,
  kind: "mcp" | "agent",
): MethodClass {
  const normalized = method.trim();
  if (
    FREE_MCP.has(normalized) ||
    (kind === "mcp" && MCP_ONLY_FREE.has(normalized))
  ) {
    return { kind: "free", method: normalized };
  }
  if (SESSION_OPENING.has(normalized)) {
    return { kind: "session_opening", method: normalized };
  }
  // tasks/get|cancel|status|resubscribe, notifications/cancelled|progress,
  // server/discover on A2A, and other methods require an existing Layer B
  // session. Payment alone must not open a grant.
  return { kind: "session_continuing", method: normalized };
}

/**
 * Cross-check Mcp-Method header against JSON-RPC body.method.
 * Missing header is allowed only when body parses; when both present they
 * must match exactly.
 */
export function assertMethodHeaderMatch(
  headerMethod: string | null,
  bodyMethod: string,
): { ok: true } | { ok: false; reason: string } {
  if (headerMethod === null || headerMethod.trim().length === 0) {
    return { ok: true };
  }
  if (headerMethod.trim() !== bodyMethod) {
    return { ok: false, reason: "mcp_method_mismatch" };
  }
  return { ok: true };
}

/**
 * True when the client will accept a JSON body.
 *
 * Stock MCP streamable-HTTP clients send
 * `Accept: application/json, text/event-stream`. The Worker always replies
 * with `Content-Type: application/json` (upstream SSE is coerced). Allow an
 * absent header, application/json, application/*, the star-star wildcard,
 * or any combined list that includes a JSON-compatible type with q > 0.
 * Return false (caller 406) only when no JSON-compatible type is offered
 * (including when JSON is listed at q=0).
 */
function acceptPartQuality(part: string): {
  mediaType: string;
  quality: number;
} {
  const segments = part.split(";");
  const mediaType = segments[0]?.trim().toLowerCase() ?? "";
  let quality = 1;
  for (const segment of segments.slice(1)) {
    const trimmed = segment.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eq).trim().toLowerCase();
    if (name !== "q") {
      continue;
    }
    const parsed = Number.parseFloat(trimmed.slice(eq + 1).trim());
    quality = Number.isFinite(parsed) ? parsed : 0;
  }
  return { mediaType, quality };
}

export function acceptsJson(accept: string | null): boolean {
  if (accept === null) {
    return true;
  }
  const trimmed = accept.trim();
  if (trimmed.length === 0) {
    return true;
  }
  for (const part of trimmed.split(",")) {
    const { mediaType, quality } = acceptPartQuality(part);
    if (quality <= 0) {
      continue;
    }
    if (
      mediaType === "application/json" ||
      mediaType === "application/*" ||
      mediaType === "*/*"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * True when Accept offers `text/event-stream` at q > 0.
 * Stock streamable-HTTP clients send that type beside `application/json`.
 * A `text/event-stream;q=0` entry does not count. A star-star wildcard does not count.
 */
export function acceptIncludesEventStream(accept: string | null): boolean {
  if (accept === null) {
    return false;
  }
  const trimmed = accept.trim();
  if (trimmed.length === 0) {
    return false;
  }
  for (const part of trimmed.split(",")) {
    const { mediaType, quality } = acceptPartQuality(part);
    if (quality <= 0) {
      continue;
    }
    if (mediaType === "text/event-stream") {
      return true;
    }
  }
  return false;
}
