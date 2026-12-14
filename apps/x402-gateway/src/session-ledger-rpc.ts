/**
 * JSON-RPC-over-fetch protocol for the session ledger Durable Object.
 *
 * Used by SessionLedgerDO (live) and the in-memory durable shim (tests).
 * Autopilot packages/entitlement remains SSOT; this ledger is the Worker's
 * durable Layer B enforcement cache only.
 *
 * AppSec: expired grants keep their idempotency index (and a spent grant
 * row) so replayed payment proofs cannot remint a fresh window/cap.
 * Cap-exhausted but unexpired grants stay on the same index for the same
 * reason: replaying that paydigest must not mint a second grant or settle
 * twice. A distinct PAYMENT-SIGNATURE (new digest) opens a fresh grant.
 */

import { buildSessionIdempotencyKey } from "./session-idempotency";
import {
  applySessionClearReservation,
  applySessionIncrement,
  applySessionRefundCallKeepStamp,
  applySessionRelease,
  applySessionRevoke,
  cloneGrant,
  createGrantFromPut,
} from "./session-ledger-ops";
import type { PaidRouteKind } from "./paid-routes";
import type { SessionGrant, SessionPutInput } from "./session-store";

export type SessionLedgerKv = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

export type SessionLedgerOp =
  | { op: "getByJti"; jti: string; nowMs?: number }
  | {
      op: "getByIdempotency";
      idempotencyKey: string;
      payer: string;
      kind: PaidRouteKind;
      slug: string;
      price: string;
      nowMs?: number;
    }
  | { op: "put"; input: SessionPutInput; nowMs?: number }
  | { op: "increment"; jti: string; nowMs: number; reservationId?: string }
  | {
      op: "release";
      jti: string;
      reservedAtMs?: number;
      reservationId?: string;
    }
  | { op: "clearReservation"; jti: string; reservationId: string }
  | { op: "revoke"; jti: string }
  | {
      op: "refundCallKeepStamp";
      jti: string;
      reservationId: string;
    }
  | { op: "readUnchargedFailureCount"; key: string }
  | { op: "recordUnchargedFailure"; key: string };

/** Serialize ledger RMW across awaits (shim + DO isolate; AppSec Lead 1). */
const ledgerLocks = new WeakMap<object, Promise<void>>();

async function withLedgerLock<T>(
  kv: object,
  run: () => Promise<T>,
): Promise<T> {
  const previous = ledgerLocks.get(kv) ?? Promise.resolve();
  let releaseLock!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  ledgerLocks.set(
    kv,
    previous.then(() => held).catch(() => held),
  );
  await previous.catch(() => undefined);
  try {
    return await run();
  } finally {
    releaseLock();
  }
}

function grantKey(jti: string): string {
  return `grant:${jti}`;
}

function idemKeyStorage(key: string): string {
  return `idem:${key}`;
}

function unchargedKey(idempotencyKey: string): string {
  return `uncharged:${idempotencyKey}`;
}

/** Persist grant without a Layer B bearer (AppSec PR #53 L1). */
function grantForStorage(grant: SessionGrant): SessionGrant {
  return { ...grant, token: "" };
}

async function readGrant(
  kv: SessionLedgerKv,
  jti: string,
): Promise<SessionGrant | null> {
  const raw = await kv.get(grantKey(jti));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as SessionGrant;
    // Defense in depth: never surface a persisted bearer even from old rows.
    return { ...parsed, token: "" };
  } catch {
    return null;
  }
}

async function writeGrant(
  kv: SessionLedgerKv,
  grant: SessionGrant,
): Promise<void> {
  await kv.put(grantKey(grant.jti), JSON.stringify(grantForStorage(grant)));
}

/**
 * Compact expired grant in place. Keeps grant + idem keys so remint stays
 * blocked; clears rate-window noise for storage hygiene.
 */
async function markGrantSpent(
  kv: SessionLedgerKv,
  grant: SessionGrant,
): Promise<SessionGrant> {
  // Clear rate-window noise and open reconcile ids together (Bugbot): leaving
  // openReservations after wiping recentCallAtMs lets a later increment reuse
  // a stamp still mapped to an abandoned reservation id.
  const spent: SessionGrant = {
    ...grantForStorage(grant),
    recentCallAtMs: [],
    openReservations: {},
  };
  await writeGrant(kv, spent);
  // Idem index untouched.
  return spent;
}

export async function executeSessionLedgerOp(
  kv: SessionLedgerKv,
  body: SessionLedgerOp,
): Promise<unknown> {
  switch (body.op) {
    case "getByJti": {
      const nowMs = body.nowMs ?? Date.now();
      const grant = await readGrant(kv, body.jti);
      if (!grant) {
        return null;
      }
      if (nowMs >= grant.expiresAtMs) {
        await markGrantSpent(kv, grant);
        // Layer B continuing: treat as miss (handler → 402).
        return null;
      }
      return cloneGrant(grant);
    }
    case "getByIdempotency": {
      const nowMs = body.nowMs ?? Date.now();
      const key = buildSessionIdempotencyKey(
        body.idempotencyKey,
        body.payer,
        body.kind,
        body.slug,
        body.price,
      );
      const jti = await kv.get(idemKeyStorage(key));
      if (!jti) {
        // No spent/live row for this paydigest — caller may put a new grant
        // (including after a previous session hit the call cap under a
        // different digest).
        return null;
      }
      const grant = await readGrant(kv, jti);
      if (!grant) {
        return null;
      }
      if (nowMs >= grant.expiresAtMs) {
        // Return spent grant so put/handler block remint; do not drop idem.
        return cloneGrant(await markGrantSpent(kv, grant));
      }
      return cloneGrant(grant);
    }
    case "put": {
      const nowMs = body.nowMs ?? Date.now();
      const key = buildSessionIdempotencyKey(
        body.input.idempotencyKey,
        body.input.payer,
        body.input.kind,
        body.input.slug,
        body.input.price,
      );
      const existingJti = await kv.get(idemKeyStorage(key));
      if (existingJti) {
        const existing = await readGrant(kv, existingJti);
        if (existing && !existing.revoked) {
          if (nowMs >= existing.expiresAtMs) {
            return cloneGrant(await markGrantSpent(kv, existing));
          }
          return cloneGrant(grantForStorage(existing));
        }
      }
      const grant = createGrantFromPut(body.input);
      const seededRaw = await kv.get(unchargedKey(body.input.idempotencyKey));
      const seeded = seededRaw ? Number(seededRaw) : 0;
      if (Number.isFinite(seeded) && seeded > 0) {
        grant.unchargedFailureCount = seeded;
      }
      await writeGrant(kv, grant);
      await kv.put(idemKeyStorage(key), grant.jti);
      return cloneGrant(grant);
    }
    case "increment": {
      const grant = await readGrant(kv, body.jti);
      if (grant && body.nowMs >= grant.expiresAtMs) {
        await markGrantSpent(kv, grant);
        return { ok: false as const, reason: "expired" as const };
      }
      const result = applySessionIncrement(
        grant,
        body.nowMs,
        body.reservationId,
      );
      if (result.ok) {
        await writeGrant(kv, result.grant);
        return {
          ok: true as const,
          grant: cloneGrant(result.grant),
          reservedAtMs: result.reservedAtMs,
        };
      }
      return result;
    }
    case "release": {
      const grant = await readGrant(kv, body.jti);
      const result = applySessionRelease(
        grant,
        body.reservedAtMs,
        body.reservationId,
      );
      if (result.ok) {
        await writeGrant(kv, result.grant);
        return { ok: true as const, grant: cloneGrant(result.grant) };
      }
      return result;
    }
    case "clearReservation": {
      const grant = await readGrant(kv, body.jti);
      const result = applySessionClearReservation(grant, body.reservationId);
      if (result.ok) {
        await writeGrant(kv, result.grant);
        return { ok: true as const, grant: cloneGrant(result.grant) };
      }
      return result;
    }
    case "revoke": {
      const grant = await readGrant(kv, body.jti);
      const revoked = applySessionRevoke(grant);
      if (!revoked) {
        return false;
      }
      await writeGrant(kv, revoked);
      return true;
    }
    case "refundCallKeepStamp": {
      const grant = await readGrant(kv, body.jti);
      const result = applySessionRefundCallKeepStamp(grant, body.reservationId);
      if (result.ok) {
        await writeGrant(kv, result.grant);
        return { ok: true as const, grant: cloneGrant(result.grant) };
      }
      return result;
    }
    case "readUnchargedFailureCount": {
      const grant = await readGrant(kv, body.key);
      if (grant) {
        return grant.unchargedFailureCount ?? 0;
      }
      const raw = await kv.get(unchargedKey(body.key));
      const count = raw ? Number(raw) : 0;
      return Number.isFinite(count) && count > 0 ? count : 0;
    }
    case "recordUnchargedFailure": {
      const grant = await readGrant(kv, body.key);
      if (grant) {
        const next = (grant.unchargedFailureCount ?? 0) + 1;
        await writeGrant(kv, { ...grant, unchargedFailureCount: next });
        return next;
      }
      const raw = await kv.get(unchargedKey(body.key));
      const current = raw ? Number(raw) : 0;
      const next = (Number.isFinite(current) && current > 0 ? current : 0) + 1;
      await kv.put(unchargedKey(body.key), String(next));
      return next;
    }
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
}

/**
 * Compact expired grant rows (strip rate windows). Never rewrites the
 * idempotency index — a reminted live grant under the same key must stay
 * pointed at the winner. Returns count of spent grants touched.
 */
export async function purgeExpiredGrantEntries(
  kv: SessionLedgerKv,
  entries: Iterable<[string, string]>,
  nowMs: number,
): Promise<number> {
  let purged = 0;
  for (const [key, raw] of entries) {
    if (!key.startsWith("grant:")) {
      continue;
    }
    let grant: SessionGrant;
    try {
      grant = JSON.parse(raw) as SessionGrant;
    } catch {
      await kv.delete(key);
      purged += 1;
      continue;
    }
    if (nowMs >= grant.expiresAtMs) {
      // Compact body only. Do not put(idem → this.jti) — that would clobber a
      // reminted live grant sharing the same idempotency key (Bugbot).
      await markGrantSpent(kv, { ...grant, token: "" });
      purged += 1;
    }
  }
  return purged;
}

export async function handleSessionLedgerRpc(
  request: Request,
  kv: SessionLedgerKv,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("method_not_allowed", { status: 405 });
  }
  let body: SessionLedgerOp;
  try {
    body = (await request.json()) as SessionLedgerOp;
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || typeof body.op !== "string") {
    return Response.json({ error: "invalid_op" }, { status: 400 });
  }
  try {
    const result = await withLedgerLock(kv, () =>
      executeSessionLedgerOp(kv, body),
    );
    return Response.json({ ok: true, result });
  } catch {
    return Response.json({ error: "ledger_unavailable" }, { status: 503 });
  }
}

/** In-memory Map backend for Vitest durable shim (no live DO/KV). */
export function createMemorySessionLedgerKv(): SessionLedgerKv {
  const map = new Map<string, string>();
  return {
    async get(key: string): Promise<string | null> {
      return map.get(key) ?? null;
    },
    async put(key: string, value: string): Promise<void> {
      map.set(key, value);
    },
    async delete(key: string): Promise<void> {
      map.delete(key);
    },
  };
}

/**
 * Test helper: same as createMemorySessionLedgerKv but exposes the Map so
 * AppSec / unit tests can assert raw persisted rows (tokens redacted in
 * assertions — never log full JWT values).
 */
export function createInspectableMemorySessionLedgerKv(): {
  kv: SessionLedgerKv;
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  const kv: SessionLedgerKv = {
    async get(key: string): Promise<string | null> {
      return map.get(key) ?? null;
    },
    async put(key: string, value: string): Promise<void> {
      map.set(key, value);
    },
    async delete(key: string): Promise<void> {
      map.delete(key);
    },
  };
  return { kv, map };
}
