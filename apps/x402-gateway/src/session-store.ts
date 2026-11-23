/**
 * Entitlement session store for Layer B grants (counters keyed by jti).
 *
 * In-memory impl is for tests / single-isolate demos only.
 * Durable Object path: `DurableSessionStore` + `SessionLedgerDO` behind
 * `X402_SESSION_STORE_BACKEND=durable` and binding `SESSION_LEDGER`
 * (default-off in wrangler — see docs/x402-gateway.md).
 * Autopilot packages/entitlement remains SSOT; Worker store is enforcement
 * cache (+ advisory entitlement-report sync when that flag is on).
 */

import type { PaidRouteKind } from "./paid-routes";
import { buildSessionIdempotencyKey } from "./session-idempotency";
import {
  applySessionIncrement,
  applySessionRevoke,
  createGrantFromPut,
} from "./session-ledger-ops";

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
 */
export class InMemorySessionStore implements SessionStore {
  private readonly byJti = new Map<string, SessionGrant>();
  private readonly byIdempotency = new Map<string, string>();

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
      buildSessionIdempotencyKey(idempotencyKey, payer, kind, slug, price),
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
    const grant = createGrantFromPut(input);
    this.byJti.set(grant.jti, grant);
    this.byIdempotency.set(
      buildSessionIdempotencyKey(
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
    const result = applySessionIncrement(this.byJti.get(jti), nowMs);
    if (result.ok) {
      this.byJti.set(jti, result.grant);
    }
    return result;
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
