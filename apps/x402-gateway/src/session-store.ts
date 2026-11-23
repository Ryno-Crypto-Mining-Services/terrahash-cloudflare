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

  private deleteGrant(grant: SessionGrant): void {
    this.byJti.delete(grant.jti);
    this.byIdempotency.delete(
      buildSessionIdempotencyKey(
        grant.idempotencyKey,
        grant.payer,
        grant.kind,
        grant.slug,
        grant.price,
      ),
    );
  }

  private activeByJti(
    jti: string,
    nowMs: number = Date.now(),
  ): SessionGrant | null {
    const grant = this.byJti.get(jti) ?? null;
    if (!grant) {
      return null;
    }
    if (nowMs >= grant.expiresAtMs) {
      this.deleteGrant(grant);
      return null;
    }
    return grant;
  }

  async getByJti(jti: string): Promise<SessionGrant | null> {
    return this.activeByJti(jti);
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
    return this.activeByJti(jti);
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
      if (existing) {
        if (Date.now() >= existing.expiresAtMs) {
          this.deleteGrant(existing);
        } else if (!existing.revoked) {
          return existing;
        }
      }
    }
    const grant = createGrantFromPut(input);
    this.byJti.set(grant.jti, grant);
    this.byIdempotency.set(key, grant.jti);
    return grant;
  }

  async increment(
    jti: string,
    nowMs: number = Date.now(),
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  > {
    const current = this.byJti.get(jti);
    if (current && nowMs >= current.expiresAtMs) {
      this.deleteGrant(current);
      return { ok: false, reason: "expired" };
    }
    const result = applySessionIncrement(current, nowMs);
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
