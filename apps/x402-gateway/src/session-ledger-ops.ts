/**
 * Pure grant mutation helpers shared by InMemorySessionStore and the
 * Durable Object / in-memory durable shim backends.
 */

import type { SessionGrant, SessionPutInput } from "./session-store";

export type IncrementResult =
  | { ok: true; grant: SessionGrant; reservedAtMs: number }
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
    openReservations: {},
    revoked: false,
    grantId: input.grantId,
  };
}

export function applySessionIncrement(
  grant: SessionGrant | null | undefined,
  nowMs: number,
  reservationId?: string,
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
  const open = { ...(grant.openReservations ?? {}) };
  if (reservationId) {
    const existing = open[reservationId];
    if (existing !== undefined) {
      // Idempotent retry after RPC timeout-after-commit (PR #83 Lead 2).
      return { ok: true, grant, reservedAtMs: existing };
    }
  }
  if (grant.callCount >= grant.callCap) {
    return { ok: false, reason: "cap" };
  }
  const windowStart = nowMs - 60_000;
  const recent = grant.recentCallAtMs.filter((t) => t >= windowStart);
  if (recent.length >= grant.rateLimit) {
    return { ok: false, reason: "rate" };
  }
  for (const [id, atMs] of Object.entries(open)) {
    if (atMs < windowStart) {
      delete open[id];
    }
  }
  // N4 residual: same-ms concurrent reserves must not share a stamp, or a
  // later release can pop the wrong reservation via lastIndexOf.
  let reservedAtMs = nowMs;
  while (recent.includes(reservedAtMs)) {
    reservedAtMs += 1;
  }
  recent.push(reservedAtMs);
  if (reservationId) {
    open[reservationId] = reservedAtMs;
  }
  const next: SessionGrant = {
    ...grant,
    recentCallAtMs: recent,
    openReservations: open,
    callCount: grant.callCount + 1,
  };
  return { ok: true, grant: next, reservedAtMs };
}

/**
 * Undo one reserved call unit (AppSec PR #82 A/B + Lead 4 / N4): decrement
 * callCount and remove the matching reserve timestamp when provided.
 * Unknown reservedAtMs is idempotent (no decrement / no newest-stamp fallback).
 * Legacy callers that omit reservedAtMs still pop the newest stamp.
 */
export function applySessionRelease(
  grant: SessionGrant | null | undefined,
  reservedAtMs?: number,
): ReleaseResult {
  if (!grant) {
    return { ok: false, reason: "missing" };
  }
  if (grant.callCount <= 0) {
    return { ok: false, reason: "empty" };
  }
  let recent: number[];
  let stamp = reservedAtMs;
  const open = { ...(grant.openReservations ?? {}) };
  if (stamp !== undefined) {
    const idx = grant.recentCallAtMs.lastIndexOf(stamp);
    if (idx < 0) {
      // Idempotent: reservation already released or never recorded.
      return { ok: false, reason: "empty" };
    }
    recent = [
      ...grant.recentCallAtMs.slice(0, idx),
      ...grant.recentCallAtMs.slice(idx + 1),
    ];
  } else {
    recent = grant.recentCallAtMs.slice(0, -1);
    stamp = grant.recentCallAtMs[grant.recentCallAtMs.length - 1];
  }
  if (stamp !== undefined) {
    for (const [id, atMs] of Object.entries(open)) {
      if (atMs === stamp) {
        delete open[id];
      }
    }
  }
  return {
    ok: true,
    grant: {
      ...grant,
      callCount: grant.callCount - 1,
      recentCallAtMs: recent,
      openReservations: open,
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
    openReservations: { ...(grant.openReservations ?? {}) },
  };
}
