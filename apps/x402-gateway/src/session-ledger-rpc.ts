/**
 * JSON-RPC-over-fetch protocol for the session ledger Durable Object.
 *
 * Used by SessionLedgerDO (live) and the in-memory durable shim (tests).
 * Autopilot packages/entitlement remains SSOT; this ledger is the Worker's
 * durable Layer B enforcement cache only.
 */

import { buildSessionIdempotencyKey } from "./session-idempotency";
import {
  applySessionIncrement,
  applySessionRevoke,
  cloneGrant,
  createGrantFromPut,
} from "./session-ledger-ops";
import type { PaidRouteKind } from "./paid-routes";
import type { SessionGrant, SessionPutInput } from "./session-store";

export type SessionLedgerKv = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
};

export type SessionLedgerOp =
  | { op: "getByJti"; jti: string }
  | {
      op: "getByIdempotency";
      idempotencyKey: string;
      payer: string;
      kind: PaidRouteKind;
      slug: string;
      price: string;
    }
  | { op: "put"; input: SessionPutInput }
  | { op: "increment"; jti: string; nowMs: number }
  | { op: "revoke"; jti: string };

function grantKey(jti: string): string {
  return `grant:${jti}`;
}

function idemKeyStorage(key: string): string {
  return `idem:${key}`;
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
    return JSON.parse(raw) as SessionGrant;
  } catch {
    return null;
  }
}

async function writeGrant(
  kv: SessionLedgerKv,
  grant: SessionGrant,
): Promise<void> {
  await kv.put(grantKey(grant.jti), JSON.stringify(grant));
}

export async function executeSessionLedgerOp(
  kv: SessionLedgerKv,
  body: SessionLedgerOp,
): Promise<unknown> {
  switch (body.op) {
    case "getByJti": {
      const grant = await readGrant(kv, body.jti);
      return grant ? cloneGrant(grant) : null;
    }
    case "getByIdempotency": {
      const key = buildSessionIdempotencyKey(
        body.idempotencyKey,
        body.payer,
        body.kind,
        body.slug,
        body.price,
      );
      const jti = await kv.get(idemKeyStorage(key));
      if (!jti) {
        return null;
      }
      const grant = await readGrant(kv, jti);
      return grant ? cloneGrant(grant) : null;
    }
    case "put": {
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
          return cloneGrant(existing);
        }
      }
      const grant = createGrantFromPut(body.input);
      await writeGrant(kv, grant);
      await kv.put(idemKeyStorage(key), grant.jti);
      return cloneGrant(grant);
    }
    case "increment": {
      const grant = await readGrant(kv, body.jti);
      const result = applySessionIncrement(grant, body.nowMs);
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
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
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
    const result = await executeSessionLedgerOp(kv, body);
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
  };
}
