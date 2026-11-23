/**
 * Classify MCP / A2A JSON-RPC methods for free vs session-opening paths.
 *
 * Free methods bypass payment but stay rate-limited and use the service
 * credential. Mcp-Method header must match JSON-RPC body.method.
 * Tool names are never used for pricing.
 */

export type MethodClass =
  | { kind: "free"; method: string }
  | { kind: "session_opening"; method: string }
  | { kind: "session_continuing"; method: string }
  | { kind: "reject"; reason: string };

const FREE_MCP = new Set([
  "initialize",
  "ping",
  "tools/list",
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/progress",
]);

/**
 * A2A task get/poll/cancel must NOT be unpaid-free: they act on tasks created
 * under the shared x402-worker-agent Keycloak identity. Without a Layer B
 * session, any caller could poll/cancel another payer's work. These fall
 * through to session_continuing (require valid Layer B JWT).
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
  if (normalized.startsWith("notifications/")) {
    return { kind: "free", method: normalized };
  }
  if (FREE_MCP.has(normalized)) {
    return { kind: "free", method: normalized };
  }
  if (SESSION_OPENING.has(normalized)) {
    return { kind: "session_opening", method: normalized };
  }
  // tasks/get|cancel|status|resubscribe and other methods require Layer B.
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

/** Reject Accept headers that request SSE / streaming for paid routes. */
export function rejectsStreamingAccept(accept: string | null): boolean {
  if (!accept) {
    return false;
  }
  const lower = accept.toLowerCase();
  return (
    lower.includes("text/event-stream") ||
    lower.includes("application/x-ndjson")
  );
}
