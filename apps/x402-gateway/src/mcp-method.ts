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
  if (FREE_MCP.has(normalized)) {
    return { kind: "free", method: normalized };
  }
  if (SESSION_OPENING.has(normalized)) {
    return { kind: "session_opening", method: normalized };
  }
  // tasks/get|cancel|status|resubscribe, notifications/cancelled|progress,
  // and other methods require an existing Layer B session.
  void kind;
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
 * True when the client offers a JSON-compatible Accept type.
 * Absent or blank Accept is allowed. JSON-compatible offers are
 * `application/json`, `application/*`, and the wildcard type, including the combined
 * Streamable HTTP header `application/json, text/event-stream`.
 * A media type with `q=0` is not offered.
 */
export function acceptsJson(accept: string | null): boolean {
  if (accept === null || accept.trim().length === 0) {
    return true;
  }
  for (const part of accept.split(",")) {
    const segments = part.split(";").map((segment) => segment.trim());
    const media = (segments[0] ?? "").toLowerCase();
    if (!media) {
      continue;
    }
    let quality = 1;
    for (const param of segments.slice(1)) {
      const eq = param.indexOf("=");
      if (eq < 0) {
        continue;
      }
      const key = param.slice(0, eq).trim().toLowerCase();
      if (key !== "q") {
        continue;
      }
      const parsed = Number(param.slice(eq + 1).trim());
      quality = Number.isFinite(parsed) ? parsed : 0;
    }
    if (quality <= 0) {
      continue;
    }
    if (
      media === "application/json" ||
      media === "application/*" ||
      media === "*/*"
    ) {
      return true;
    }
  }
  return false;
}
