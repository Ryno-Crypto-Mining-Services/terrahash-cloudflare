/**
 * Entitlement session store for Layer B grants (counters keyed by jti).
 *
 * In-memory impl is for tests / single-isolate demos only.
 * Live sale is blocked until a durable ledger (proposed: Durable Object per
 * jti/settleRef, or KV+DO hybrid; Autopilot packages/entitlement remains SSOT).
 * Do NOT enable a live storage binding in this MVP.
 */

import type { PaidRouteKind } from "./paid-routes";

export type SessionGrant = {
  /** Layer B jti — primary counter key. */
  jti: string;
  /** Compact Layer B JWT (optional cache; client may resend). */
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
  revoked: boolean;
  grantId: string;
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
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  >;
  revoke(jti: string): Promise<boolean>;
};

/**
 * Process-local store. Not durable across isolate recycles.
 *
 * Durable Object proposal: one DO id = jti (or settleRef); alarm at exp;
 * atomic increment for callCount/rate window.
 * KV proposal: session:{jti} with expirationTtl; pair with DO for counters
 * because KV lacks safe concurrent increment.
 */
export class InMemorySessionStore implements SessionStore {
  private readonly byJti = new Map<string, SessionGrant>();
  private readonly byIdempotency = new Map<string, string>();

  private idemKey(
    idempotencyKey: string,
    payer: string,
    kind: PaidRouteKind,
    slug: string,
    price: string,
  ): string {
    return `${payer.trim().toLowerCase()}|${idempotencyKey.trim()}|${kind}|${slug}|${price.trim()}`;
  }

  async getByJti(jti: string): Promise<SessionGrant | null> {
    return this.byJti.get(jti) ?? null;
  }

  async getByIdempotency(
    idempotencyKey: string,
    payer: string,
    kind: PaidRouteKind,
    slug: string,
    price: string,
  ): Promise<SessionGrant | null> {
    const jti = this.byIdempotency.get(
      this.idemKey(idempotencyKey, payer, kind, slug, price),
    );
    if (!jti) {
      return null;
    }
    return this.getByJti(jti);
  }

  async put(input: SessionPutInput): Promise<SessionGrant> {
    const existing = await this.getByIdempotency(
      input.idempotencyKey,
      input.payer,
      input.kind,
      input.slug,
      input.price,
    );
    if (existing && !existing.revoked) {
      return existing;
    }
    const grant: SessionGrant = {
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
    this.byJti.set(grant.jti, grant);
    this.byIdempotency.set(
      this.idemKey(
        grant.idempotencyKey,
        grant.payer,
        grant.kind,
        grant.slug,
        grant.price,
      ),
      grant.jti,
    );
    return grant;
  }

  async increment(
    jti: string,
    nowMs: number = Date.now(),
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  > {
    const grant = this.byJti.get(jti);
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
    grant.recentCallAtMs = recent;
    grant.callCount += 1;
    this.byJti.set(jti, grant);
    return { ok: true, grant };
  }

  async revoke(jti: string): Promise<boolean> {
    const grant = this.byJti.get(jti);
    if (!grant) {
      return false;
    }
    grant.revoked = true;
    this.byJti.set(jti, grant);
    return true;
  }
}
