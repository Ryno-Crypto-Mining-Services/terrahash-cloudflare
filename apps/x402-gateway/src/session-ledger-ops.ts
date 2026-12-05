/**
 * Pure grant mutation helpers shared by InMemorySessionStore and the
 * Durable Object / in-memory durable shim backends.
 */

import type { SessionGrant, SessionPutInput } from "./session-store";

export type IncrementResult =
  | { ok: true; grant: SessionGrant }
  | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" };

export type ReleaseResult =
  | { ok: true; grant: SessionGrant }
  | { ok: false; reason: "missing" | "empty" };

/**
 * Build a grant record for persistence.
 *
 * AppSec (PR #53 L1): never persist the Layer B bearer JWT. Callers may still
 * pass `input.token` for API compatibility; it is discarded. Idempotent replay
 * must re-sign from grant metadata (see session-handler).
 */
export function createGrantFromPut(input: SessionPutInput): SessionGrant {
  return {
    jti: input.jti,
    token: "",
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

/**
 * Undo one reserved call unit (AppSec PR #82 A/B): decrement callCount and
 * drop the newest rate-window stamp. Used when upstream fails after reserve.
 */
export function applySessionRelease(
  grant: SessionGrant | null | undefined,
): ReleaseResult {
  if (!grant) {
    return { ok: false, reason: "missing" };
  }
  if (grant.callCount <= 0) {
    return { ok: false, reason: "empty" };
  }
  const recent = grant.recentCallAtMs.slice(0, -1);
  return {
    ok: true,
    grant: {
      ...grant,
      callCount: grant.callCount - 1,
      recentCallAtMs: recent,
    },
  };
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
