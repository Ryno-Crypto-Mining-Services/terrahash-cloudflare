/**
 * Upstream forwarder seam + Phase 2 internal payment context.
 *
 * MVP wires RegistryGatewayForwarder (HTTPS allowlist). TA-345 may inject an
 * optional same-account `REGISTRY_GATEWAY` Fetcher for registry hops only
 * (transport isolation from Keycloak) — not Phase 2 edge-gateway ownership.
 * Phase 2 still swaps in an InternalPaymentContext + edge-gateway forwarder
 * without changing pricing/session code.
 */

import type { PaidRouteKind } from "../paid-routes";

/**
 * Phase 2 signed context claims (asymmetric; short TTL).
 * Defined here so both Workers share the contract shape. MVP does not mint
 * or forward this context to edge-gateway (TA-345 `REGISTRY_GATEWAY` is a
 * transport Fetcher only). Distinct from Layer B session JWT (Layer B never
 * leaves the Worker↔client boundary).
 */
export type InternalPaymentContext = {
  slug: string;
  payer: string;
  settle_ref: string;
  session_exp: number;
  aud: string;
  jti: string;
};

export type UpstreamForwardContext = {
  requestId: string;
  kind: PaidRouteKind;
  slug: string;
  gatewayPath: string;
  /** Bearer token minted by Worker IdP client (service credential). */
  idpAccessToken: string;
  /** Optional entitlement session metadata for signed payer/settle header. */
  payment?: {
    payer: string;
    settleRef: string;
    sessionExp: number;
  };
  /**
   * Registry rejected the Worker bearer (HTTP 401/403). Session handler
   * clears the isolate IdP cache. Required for MCP prime: registry auth
   * rejects are normalized to Worker 502, so outer status checks alone miss
   * them (Security Review #87 / Lead 2).
   */
  onBearerRejected?: () => void;
};

/**
 * Identity mark: tools/call (or sole upstream hop) was dispatched.
 * Session handler keeps the reserved call unit when set (AppSec Lead 2 / L2).
 * WeakSet — never mutate Response/Error (R2); call-site Proxies cannot fool
 * read-back (R1).
 */
const paidHopDispatched = new WeakSet<object>();

export type PaidHopDispatchedError = Error & { cause?: unknown };

/**
 * Mark a Response so the session handler keeps the reserved unit.
 * Same Response identity must be checked before any clone (e.g. withHeaders).
 */
export function markPaidHopDispatched(response: Response): Response {
  paidHopDispatched.add(response);
  return response;
}

/**
 * Mark a thrown value so the session handler keeps the reserved unit (N2 / L2).
 * Always wraps — never mutates caller-controlled values. A stateful Proxy can
 * accept Symbol assignment and pass an immediate read-back, then lie later;
 * wrapping keeps the marker on an object we own (R1).
 */
export function markPaidHopDispatchedError(err: unknown): unknown {
  const wrapped = new Error("paid_hop_dispatched") as PaidHopDispatchedError;
  wrapped.cause = err;
  paidHopDispatched.add(wrapped);
  return wrapped;
}

export function wasPaidHopDispatched(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    paidHopDispatched.has(value as object)
  );
}

/**
 * Worker-authored upstream failure bodies (prime / registry unavailable).
 * Session handler may keep these JSON bodies when attaching session_issued
 * instead of replacing with a generic upstream_error (still never echoes
 * registry status codes or upstream payloads).
 */
const workerAuthoredUpstreamError = new WeakSet<object>();

export function markWorkerAuthoredUpstreamError(response: Response): Response {
  workerAuthoredUpstreamError.add(response);
  return response;
}

export function isWorkerAuthoredUpstreamError(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    workerAuthoredUpstreamError.has(value as object)
  );
}

export type UpstreamForwarder = {
  forward(ctx: UpstreamForwardContext, request: Request): Promise<Response>;
};
