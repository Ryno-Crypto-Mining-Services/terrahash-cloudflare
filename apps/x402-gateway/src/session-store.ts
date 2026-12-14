/**
 * Entitlement session store for Layer B grants (counters keyed by jti).
 *
 * In-memory impl is for tests / single-isolate demos only.
 * Durable Object path: `DurableSessionStore` + `SessionLedgerDO` behind
 * `X402_SESSION_STORE_BACKEND=durable` and binding `SESSION_LEDGER`
 * (production wrangler pins both; local/staging stay memory).
 * Autopilot packages/entitlement remains SSOT; Worker store is enforcement
 * cache (+ advisory entitlement-report sync when that flag is on).
 *
 * AppSec: expired grants must keep their idempotency index so a replayed
 * payment proof cannot remint a fresh window/cap after expiry.
 */

import type { PaidRouteKind } from "./paid-routes";
import { buildSessionIdempotencyKey } from "./session-idempotency";
import {
  applySessionClearReservation,
  applySessionIncrement,
  applySessionRefundCallKeepStamp,
  applySessionRelease,
  applySessionRevoke,
  createGrantFromPut,
  UNCHARGED_COUNTER_TTL_MS,
} from "./session-ledger-ops";

export type SessionGrant = {
  /** Layer B jti — primary counter key. */
  jti: string;
  /**
   * Layer B JWT cache — always empty in persisted stores (AppSec PR #53 L1).
   * Clients resend `X-TerraHash-Session-Token`; idempotent payment replay
   * re-signs from grant metadata instead of reading a stored bearer.
   */
  token: string;
  settleRef: string;
  payer: string;
  slug: string;
  kind: PaidRouteKind;
  price: string;
  idempotencyKey: string;
  expiresAtMs: number;
  callCap: number;
  callCount: number;
  rateLimit: number;
  recentCallAtMs: number[];
  /**
   * Open reserve ids → stamp (PR #83 Lead 2). Lets increment retry after an
   * RPC timeout without double-burning a call unit.
   */
  openReservations?: Record<string, number>;
  revoked: boolean;
  grantId: string;
  /**
   * Validation and upstream-unavailable failures already refunded in this
   * session. Absent on older rows; treat as 0. Not a call-cap counter.
   */
  unchargedFailureCount?: number;
};

export type SessionPutInput = {
  jti: string;
  token: string;
  settleRef: string;
  payer: string;
  slug: string;
  kind: PaidRouteKind;
  price: string;
  idempotencyKey: string;
  expiresAtMs: number;
  callCap: number;
  rateLimit: number;
  grantId: string;
};

export type SessionStore = {
  getByJti(jti: string): Promise<SessionGrant | null>;
  /**
   * Idempotency is scoped to payer + key + kind + slug + price so a replay
   * on a different product or after a price change cannot reuse another grant.
   * May return an **expired** grant so callers block remint (increment → 402).
   */
  getByIdempotency(
    idempotencyKey: string,
    payer: string,
    kind: PaidRouteKind,
    slug: string,
    price: string,
  ): Promise<SessionGrant | null>;
  put(input: SessionPutInput): Promise<SessionGrant>;
  increment(
    jti: string,
    nowMs?: number,
    /** Stable per-request id for timeout-safe retry (PR #83 Lead 2). */
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant; reservedAtMs: number }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  >;
  /**
   * Refund one reserved call unit after pre-send upstream failure.
   * Pass `reservedAtMs` from the matching increment to drop that stamp.
   * When stamp is unknown (N-1 timeout), pass `reservationId` alone.
   */
  release(
    jti: string,
    reservedAtMs?: number,
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" }
  >;
  /**
   * Drop an open reconcile id after the paid unit is kept (PR #83 N-3).
   */
  clearReservation(
    jti: string,
    reservationId: string,
  ): Promise<
    { ok: true; grant: SessionGrant } | { ok: false; reason: "missing" }
  >;
  revoke(jti: string): Promise<boolean>;
  /**
   * Refund one reserved call but keep its rate-limit stamp. The cap check
   * and the uncharged-failure increment are one operation. Optional so
   * partial test stores stay assignable. Missing means the caller charges.
   */
  refundCallKeepStamp?(
    jti: string,
    reservedAtMs: number | undefined,
    reservationId: string,
    cap: number,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" | "cap" }
  >;
  /**
   * Atomically claim one opening-path uncharged failure for this paydigest
   * when the count is still under `cap`. False means charge.
   */
  claimUnchargedFailure?(key: string, cap: number): Promise<boolean>;
};

/**
 * Process-local store. Not durable across isolate recycles.
 */
export class InMemorySessionStore implements SessionStore {
  private readonly byJti = new Map<string, SessionGrant>();
  private readonly byIdempotency = new Map<string, string>();
  /** Opening-path uncharged failures, keyed by payment idempotency key. */
  private readonly unchargedByKey = new Map<
    string,
    { count: number; expiresAtMs: number }
  >();

  private dropExpiredUncharged(nowMs: number): void {
    for (const [key, counter] of this.unchargedByKey) {
      if (nowMs >= counter.expiresAtMs) {
        this.unchargedByKey.delete(key);
      }
    }
  }

  private readUncharged(
    key: string,
    nowMs: number,
  ): { count: number; expiresAtMs: number } | null {
    const counter = this.unchargedByKey.get(key);
    if (!counter || nowMs >= counter.expiresAtMs) {
      this.unchargedByKey.delete(key);
      return null;
    }
    return counter;
  }

  async getByJti(jti: string): Promise<SessionGrant | null> {
    const grant = this.byJti.get(jti) ?? null;
    if (!grant) {
      return null;
    }
    // Layer B continuing path: expired → miss (402). Keep row + idem index.
    if (Date.now() >= grant.expiresAtMs) {
      return null;
    }
    return grant;
  }

  async getByIdempotency(
    idempotencyKey: string,
    payer: string,
    kind: PaidRouteKind,
    slug: string,
    price: string,
  ): Promise<SessionGrant | null> {
    const jti = this.byIdempotency.get(
      buildSessionIdempotencyKey(idempotencyKey, payer, kind, slug, price),
    );
    if (!jti) {
      return null;
    }
    // Return expired grants too — payment replay must not remint.
    return this.byJti.get(jti) ?? null;
  }

  async put(input: SessionPutInput): Promise<SessionGrant> {
    const key = buildSessionIdempotencyKey(
      input.idempotencyKey,
      input.payer,
      input.kind,
      input.slug,
      input.price,
    );
    const existingJti = this.byIdempotency.get(key);
    if (existingJti) {
      const existing = this.byJti.get(existingJti);
      // Non-revoked (including expired) blocks remint under the same idem key.
      if (existing && !existing.revoked) {
        this.unchargedByKey.delete(input.idempotencyKey);
        return existing;
      }
    }
    const grant = createGrantFromPut(input);
    const seeded = this.readUncharged(input.idempotencyKey, Date.now());
    if (seeded && seeded.count > 0) {
      grant.unchargedFailureCount = seeded.count;
    }
    this.unchargedByKey.delete(input.idempotencyKey);
    this.dropExpiredUncharged(Date.now());
    this.byJti.set(grant.jti, grant);
    this.byIdempotency.set(key, grant.jti);
    return grant;
  }

  async increment(
    jti: string,
    nowMs: number = Date.now(),
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant; reservedAtMs: number }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  > {
    const current = this.byJti.get(jti);
    // Do not drop idempotency on expiry — remint must stay blocked.
    const result = applySessionIncrement(current, nowMs, reservationId);
    if (result.ok) {
      this.byJti.set(jti, result.grant);
    }
    return result;
  }

  async release(
    jti: string,
    reservedAtMs?: number,
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" }
  > {
    const result = applySessionRelease(
      this.byJti.get(jti),
      reservedAtMs,
      reservationId,
    );
    if (result.ok) {
      this.byJti.set(jti, result.grant);
    }
    return result;
  }

  async clearReservation(
    jti: string,
    reservationId: string,
  ): Promise<
    { ok: true; grant: SessionGrant } | { ok: false; reason: "missing" }
  > {
    const result = applySessionClearReservation(
      this.byJti.get(jti),
      reservationId,
    );
    if (result.ok) {
      this.byJti.set(jti, result.grant);
    }
    return result;
  }

  async refundCallKeepStamp(
    jti: string,
    _reservedAtMs: number | undefined,
    reservationId: string,
    cap: number,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" | "cap" }
  > {
    const result = applySessionRefundCallKeepStamp(
      this.byJti.get(jti),
      reservationId,
      cap,
    );
    if (result.ok) {
      this.byJti.set(jti, result.grant);
    }
    return result;
  }

  async claimUnchargedFailure(key: string, cap: number): Promise<boolean> {
    const nowMs = Date.now();
    this.dropExpiredUncharged(nowMs);
    const grant = this.byJti.get(key);
    if (grant) {
      const used = grant.unchargedFailureCount ?? 0;
      if (!Number.isFinite(cap) || used >= cap) {
        return false;
      }
      grant.unchargedFailureCount = used + 1;
      return true;
    }
    const current = this.readUncharged(key, nowMs);
    const used = current?.count ?? 0;
    if (!Number.isFinite(cap) || used >= cap) {
      return false;
    }
    this.unchargedByKey.set(key, {
      count: used + 1,
      expiresAtMs: current?.expiresAtMs ?? nowMs + UNCHARGED_COUNTER_TTL_MS,
    });
    return true;
  }

  async revoke(jti: string): Promise<boolean> {
    const revoked = applySessionRevoke(this.byJti.get(jti));
    if (!revoked) {
      return false;
    }
    this.byJti.set(jti, revoked);
    return true;
  }
}
