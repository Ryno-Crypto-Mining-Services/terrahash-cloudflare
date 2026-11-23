/**
 * Pure grant mutation helpers shared by InMemorySessionStore and the
 * Durable Object / in-memory durable shim backends.
 */

import type { SessionGrant, SessionPutInput } from "./session-store";

export type IncrementResult =
  | { ok: true; grant: SessionGrant }
  | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" };

export function createGrantFromPut(input: SessionPutInput): SessionGrant {
  return {
    jti: input.jti,
    token: input.token,
    settleRef: input.settleRef,
    payer: input.payer,
    slug: input.slug,
    kind: input.kind,
    price: input.price,
    idempotencyKey: input.idempotencyKey,
    expiresAtMs: input.expiresAtMs,
    callCap: input.callCap,
    callCount: 0,
    rateLimit: input.rateLimit,
    recentCallAtMs: [],
    revoked: false,
    grantId: input.grantId,
  };
}

export function applySessionIncrement(
  grant: SessionGrant | null | undefined,
  nowMs: number,
): IncrementResult {
  if (!grant) {
    return { ok: false, reason: "missing" };
  }
  if (grant.revoked) {
    return { ok: false, reason: "revoked" };
  }
  if (nowMs >= grant.expiresAtMs) {
    return { ok: false, reason: "expired" };
  }
  if (grant.callCount >= grant.callCap) {
    return { ok: false, reason: "cap" };
  }
  const windowStart = nowMs - 60_000;
  const recent = grant.recentCallAtMs.filter((t) => t >= windowStart);
  if (recent.length >= grant.rateLimit) {
    return { ok: false, reason: "rate" };
  }
  recent.push(nowMs);
  const next: SessionGrant = {
    ...grant,
    recentCallAtMs: recent,
    callCount: grant.callCount + 1,
  };
  return { ok: true, grant: next };
}

export function applySessionRevoke(
  grant: SessionGrant | null | undefined,
): SessionGrant | null {
  if (!grant) {
    return null;
  }
  return { ...grant, revoked: true };
}

export function cloneGrant(grant: SessionGrant): SessionGrant {
  return {
    ...grant,
    recentCallAtMs: [...grant.recentCallAtMs],
  };
}
