/**
 * Upstream forwarder seam + Phase 2 internal payment context.
 *
 * MVP wires RegistryGatewayForwarder. Phase 2 swaps in an edge-gateway
 * service-binding forwarder without changing pricing/session code.
 */

import type { PaidRouteKind } from "../paid-routes";

/**
 * Phase 2 signed context claims (asymmetric; short TTL).
 * Defined here so both Workers share the contract shape; MVP does not wire
 * a service binding to edge-gateway. Distinct from Layer B session JWT
 * (Layer B never leaves the Worker↔client boundary).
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
};

/**
 * Internal marker: tools/call (or sole upstream hop) was dispatched.
 * Session handler keeps the reserved call unit when set (AppSec Lead 2).
 */
export const PAID_HOP_DISPATCHED = Symbol.for(
  "terrahash.x402.paidHopDispatched",
);

export type ResponseWithPaidHop = Response & {
  [PAID_HOP_DISPATCHED]?: boolean;
};

export function markPaidHopDispatched(response: Response): Response {
  (response as ResponseWithPaidHop)[PAID_HOP_DISPATCHED] = true;
  return response;
}

/** Mark a thrown error so the session handler keeps the reserved unit (N2). */
export function markPaidHopDispatchedError(err: unknown): unknown {
  if (err !== null && typeof err === "object") {
    (err as ResponseWithPaidHop)[PAID_HOP_DISPATCHED] = true;
  }
  return err;
}

export function wasPaidHopDispatched(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as ResponseWithPaidHop)[PAID_HOP_DISPATCHED] === true
  );
}

export type UpstreamForwarder = {
  forward(ctx: UpstreamForwardContext, request: Request): Promise<Response>;
};
