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

export type RefundKeepStampResult =
  | { ok: true; grant: SessionGrant }
  | { ok: false; reason: "missing" | "empty" | "cap" };

export type ClearReservationResult =
  { ok: true; grant: SessionGrant } | { ok: false; reason: "missing" };

/**
 * Open reconcile-id TTL (PR #83 N-3). Shorter than the 60s rate window so a
 * finished/abandoned id cannot skip cap/rate for a full minute; longer than
 * two RPC timeouts (~10s) so Lead-2 idempotent reconcile still hits.
 */
export const OPEN_RESERVATION_TTL_MS = 15_000;

/** Rate-limit sliding window for recentCallAtMs. */
export const RATE_LIMIT_WINDOW_MS = 60_000;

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
  const openCutoff = nowMs - OPEN_RESERVATION_TTL_MS;
  for (const [id, atMs] of Object.entries(open)) {
    if (atMs < openCutoff) {
      delete open[id];
    }
  }
  if (reservationId) {
    const existing = open[reservationId];
    if (existing !== undefined) {
      // Idempotent retry after RPC timeout-after-commit (PR #83 Lead 2).
      return {
        ok: true,
        grant: { ...grant, openReservations: open },
        reservedAtMs: existing,
      };
    }
  }
  if (grant.callCount >= grant.callCap) {
    return { ok: false, reason: "cap" };
  }
  const windowStart = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = grant.recentCallAtMs.filter((t) => t >= windowStart);
  if (recent.length >= grant.rateLimit) {
    return { ok: false, reason: "rate" };
  }
  // N4 / Bugbot: stamps must be unique across recentCallAtMs AND open map
  // values. Compaction or partial clears can empty recent while open still
  // holds stamps; release then collapses multiple ids that share one stamp.
  const openStamps = new Set(Object.values(open));
  let reservedAtMs = nowMs;
  while (recent.includes(reservedAtMs) || openStamps.has(reservedAtMs)) {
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
 * When `reservationId` is set and stamp omitted, look up the open map (N-1).
 */
export function applySessionRelease(
  grant: SessionGrant | null | undefined,
  reservedAtMs?: number,
  reservationId?: string,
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
  if (stamp === undefined && reservationId) {
    stamp = open[reservationId];
    if (stamp === undefined) {
      return { ok: false, reason: "empty" };
    }
  }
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
  if (reservationId) {
    delete open[reservationId];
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

/**
 * How long a pre-grant uncharged-failure counter lives when the opening
 * payment never settles. Matches the one-hour paid session window. The
 * grant put deletes the row earlier, after copying the count onto the grant.
 */
export const UNCHARGED_COUNTER_TTL_MS = 60 * 60 * 1000;

/**
 * Undo one reserved call unit without removing its rate-limit stamp.
 * The cap check and the counter increment happen together. At the cap the
 * reservation stays open and the caller keeps the unit. Idempotent when the
 * reservation id is already gone.
 */
export function applySessionRefundCallKeepStamp(
  grant: SessionGrant | null | undefined,
  reservationId: string,
  cap: number,
): RefundKeepStampResult {
  if (!grant) {
    return { ok: false, reason: "missing" };
  }
  if (grant.callCount <= 0) {
    return { ok: false, reason: "empty" };
  }
  const open = { ...(grant.openReservations ?? {}) };
  if (!(reservationId in open)) {
    return { ok: false, reason: "empty" };
  }
  const used = grant.unchargedFailureCount ?? 0;
  if (!Number.isFinite(cap) || used >= cap) {
    return { ok: false, reason: "cap" };
  }
  delete open[reservationId];
  return {
    ok: true,
    grant: {
      ...grant,
      callCount: grant.callCount - 1,
      recentCallAtMs: [...grant.recentCallAtMs],
      openReservations: open,
      unchargedFailureCount: used + 1,
    },
  };
}

/**
 * Drop an open reconcile id after the paid unit is kept (PR #83 N-3).
 * Does not change callCount — only prevents idempotent reuse of the id.
 */
export function applySessionClearReservation(
  grant: SessionGrant | null | undefined,
  reservationId: string,
): ClearReservationResult {
  if (!grant) {
    return { ok: false, reason: "missing" };
  }
  const open = { ...(grant.openReservations ?? {}) };
  if (!(reservationId in open)) {
    return { ok: true, grant };
  }
  delete open[reservationId];
  return { ok: true, grant: { ...grant, openReservations: open } };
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
