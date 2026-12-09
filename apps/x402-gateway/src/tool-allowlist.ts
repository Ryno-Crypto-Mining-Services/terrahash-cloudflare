/**
 * Allowlist checks for paid MCP `tools/call` before any payment challenge.
 *
 * Auth-server denies `tool='None'`; Gate 2 Q5 paid a bare tools/call then 403.
 * Reject missing/unknown names before 402 so Exact never settles that shape.
 */

export type ToolsCallNameResult =
  | { ok: true; name: string }
  | { ok: false; reason: string };

/**
 * Extract JSON-RPC `params.name` for `tools/call`.
 * Does not accept non-string names or empty strings.
 */
export function extractToolsCallName(
  body: Record<string, unknown>,
): ToolsCallNameResult {
  const params = body.params;
  if (params === null || params === undefined) {
    return { ok: false, reason: "tools_call_missing_params" };
  }
  if (typeof params !== "object" || Array.isArray(params)) {
    return { ok: false, reason: "tools_call_invalid_params" };
  }
  const name = (params as Record<string, unknown>).name;
  if (typeof name !== "string" || name.trim().length === 0) {
    return { ok: false, reason: "tools_call_missing_name" };
  }
  return { ok: true, name: name.trim() };
}

/**
 * Require `params.name` on the slug allowlist for `tools/call`.
 * Empty allowlist fails closed (misconfigured route).
 */
export function assertAllowedToolsCall(input: {
  method: string;
  body: Record<string, unknown>;
  allowedTools: readonly string[] | undefined;
}): ToolsCallNameResult | { ok: true; name: null } {
  if (input.method.trim() !== "tools/call") {
    return { ok: true, name: null };
  }
  const extracted = extractToolsCallName(input.body);
  if (!extracted.ok) {
    return extracted;
  }
  // Production MCP rows set allowedTools from config. When omitted (unit
  // fixtures / agent routes), require a non-empty name only.
  if (input.allowedTools === undefined) {
    return extracted;
  }
  if (input.allowedTools.length === 0) {
    return { ok: false, reason: "tools_call_allowlist_unconfigured" };
  }
  if (!input.allowedTools.includes(extracted.name)) {
    return { ok: false, reason: "tools_call_name_not_allowed" };
  }
  return extracted;
}
