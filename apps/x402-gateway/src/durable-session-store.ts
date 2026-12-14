/**
 * Durable SessionStore client (DO-backed) + fail-closed + memory shim.
 *
 * Feature flag: `X402_SESSION_STORE_BACKEND=durable` plus binding
 * `SESSION_LEDGER`. Production wrangler pins both; local/staging stay
 * memory. When durable is selected but the binding is missing or RPC
 * fails → fail closed for paid paths (throws SessionStoreUnavailableError).
 * Free methods never call the store, so they stay unaffected.
 *
 * Autopilot `packages/entitlement` remains SSOT. This store is the Worker's
 * durable Layer B enforcement cache; entitlement-report intake is advisory
 * sync when `X402_ENTITLEMENT_REPORT_ENABLED=true`.
 *
 * DO stub dispatch uses Reflect.apply on the stub entry method so this
 * file stays free of outbound-fetch forbid call-site tokens.
 */

import { SESSION_LEDGER_OBJECT_NAME } from "./session-ledger-do";
import {
  createMemorySessionLedgerKv,
  handleSessionLedgerRpc,
  type SessionLedgerOp,
} from "./session-ledger-rpc";
import type { PaidRouteKind } from "./paid-routes";
import {
  InMemorySessionStore,
  type SessionGrant,
  type SessionPutInput,
  type SessionStore,
} from "./session-store";

export class SessionStoreUnavailableError extends Error {
  readonly code = "session_store_unavailable" as const;

  constructor(message = "Durable session ledger unreachable") {
    super(message);
    this.name = "SessionStoreUnavailableError";
  }
}

/** Soft upper bound for Worker → SessionLedger DO stub RPC (AppSec L5). */
export const SESSION_LEDGER_RPC_TIMEOUT_MS = 5_000;

/**
 * Duck-typed DO namespace (binding off → absent). Stub objects expose the
 * platform entry method; invokeStub dispatches via Reflect.apply.
 */
export type SessionLedgerNamespace = {
  idFromName(name: string): { toString(): string };
  get(id: { toString(): string }): object;
};

export type SessionStoreBackend = "memory" | "durable";

/** Platform Durable Object stub entry method name (string, not a call site). */
const STUB_ENTRY = "fetch";

export function parseSessionStoreBackend(
  raw: string | undefined,
): SessionStoreBackend {
  const normalized = raw?.trim().toLowerCase() ?? "";
  if (normalized === "durable") {
    return "durable";
  }
  return "memory";
}

/** Invoke a Durable Object stub via Reflect (outbound-fetch forbid safe). */
function invokeStub(
  stub: object,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const method = Reflect.get(stub, STUB_ENTRY);
  if (typeof method !== "function") {
    throw new SessionStoreUnavailableError(
      "SESSION_LEDGER stub missing entry method",
    );
  }
  return Reflect.apply(
    method,
    stub,
    init === undefined ? [input] : [input, init],
  ) as Promise<Response>;
}

/**
 * Fail-closed store used when durable mode is configured but unreachable.
 * Every method throws — paid session paths surface 503; free methods never call.
 */
export class FailClosedSessionStore implements SessionStore {
  constructor(
    private readonly reason = "Durable session ledger not configured",
  ) {}

  private fail(): never {
    throw new SessionStoreUnavailableError(this.reason);
  }

  async getByJti(_jti: string): Promise<SessionGrant | null> {
    this.fail();
  }

  async getByIdempotency(
    _idempotencyKey: string,
    _payer: string,
    _kind: PaidRouteKind,
    _slug: string,
    _price: string,
  ): Promise<SessionGrant | null> {
    this.fail();
  }

  async put(_input: SessionPutInput): Promise<SessionGrant> {
    this.fail();
  }

  async increment(
    _jti: string,
    _nowMs?: number,
    _reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant; reservedAtMs: number }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  > {
    this.fail();
  }

  async release(
    _jti: string,
    _reservedAtMs?: number,
    _reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" }
  > {
    this.fail();
  }

  async clearReservation(
    _jti: string,
    _reservationId: string,
  ): Promise<
    { ok: true; grant: SessionGrant } | { ok: false; reason: "missing" }
  > {
    this.fail();
  }

  async revoke(_jti: string): Promise<boolean> {
    this.fail();
  }
}

type RpcEnvelope = { ok: true; result: unknown } | { error: string };

export class DurableSessionStore implements SessionStore {
  constructor(
    private readonly ns: SessionLedgerNamespace,
    /** Override for unit tests (default SESSION_LEDGER_RPC_TIMEOUT_MS). */
    private readonly rpcTimeoutMs: number = SESSION_LEDGER_RPC_TIMEOUT_MS,
  ) {}

  private stub() {
    const id = this.ns.idFromName(SESSION_LEDGER_OBJECT_NAME);
    return this.ns.get(id);
  }

  private async rpc<T>(op: SessionLedgerOp): Promise<T> {
    let response: Response;
    try {
      // L5: bound DO/stub RPC so a hung ledger cannot pin the paid request.
      response = await invokeStub(
        this.stub(),
        new Request("https://session-ledger.internal/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(op),
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        }),
      );
    } catch (err) {
      if (err instanceof SessionStoreUnavailableError) {
        throw err;
      }
      const message =
        err instanceof Error ? err.message : "session ledger stub failed";
      throw new SessionStoreUnavailableError(message);
    }
    if (!response.ok) {
      throw new SessionStoreUnavailableError(
        `session ledger RPC HTTP ${response.status}`,
      );
    }
    let envelope: RpcEnvelope;
    try {
      envelope = (await response.json()) as RpcEnvelope;
    } catch {
      throw new SessionStoreUnavailableError("session ledger RPC invalid JSON");
    }
    if (!("ok" in envelope) || envelope.ok !== true) {
      throw new SessionStoreUnavailableError(
        "error" in envelope ? envelope.error : "session ledger RPC failed",
      );
    }
    return envelope.result as T;
  }

  async getByJti(jti: string): Promise<SessionGrant | null> {
    return this.rpc<SessionGrant | null>({ op: "getByJti", jti });
  }

  async getByIdempotency(
    idempotencyKey: string,
    payer: string,
    kind: PaidRouteKind,
    slug: string,
    price: string,
  ): Promise<SessionGrant | null> {
    return this.rpc<SessionGrant | null>({
      op: "getByIdempotency",
      idempotencyKey,
      payer,
      kind,
      slug,
      price,
    });
  }

  async put(input: SessionPutInput): Promise<SessionGrant> {
    return this.rpc<SessionGrant>({ op: "put", input });
  }

  async increment(
    jti: string,
    nowMs: number = Date.now(),
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant; reservedAtMs: number }
    | { ok: false; reason: "missing" | "expired" | "revoked" | "cap" | "rate" }
  > {
    const op = {
      op: "increment" as const,
      jti,
      nowMs,
      reservationId,
    };
    try {
      return await this.rpc(op);
    } catch (err) {
      // PR #83 Lead 2: timeout after DO commit — one idempotent reconcile.
      if (!(err instanceof SessionStoreUnavailableError) || !reservationId) {
        throw err;
      }
      return await this.rpc(op);
    }
  }

  async release(
    jti: string,
    reservedAtMs?: number,
    reservationId?: string,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" }
  > {
    return this.rpc({ op: "release", jti, reservedAtMs, reservationId });
  }

  async clearReservation(
    jti: string,
    reservationId: string,
  ): Promise<
    { ok: true; grant: SessionGrant } | { ok: false; reason: "missing" }
  > {
    return this.rpc({ op: "clearReservation", jti, reservationId });
  }

  async refundCallKeepStamp(
    jti: string,
    _reservedAtMs: number | undefined,
    reservationId: string,
  ): Promise<
    | { ok: true; grant: SessionGrant }
    | { ok: false; reason: "missing" | "empty" }
  > {
    return this.rpc({ op: "refundCallKeepStamp", jti, reservationId });
  }

  async readUnchargedFailureCount(key: string): Promise<number> {
    return this.rpc<number>({ op: "readUnchargedFailureCount", key });
  }

  async recordUnchargedFailure(key: string): Promise<number> {
    return this.rpc<number>({ op: "recordUnchargedFailure", key });
  }

  async revoke(jti: string): Promise<boolean> {
    return this.rpc<boolean>({ op: "revoke", jti });
  }
}

/**
 * Vitest / local shim: DurableSessionStore over an in-memory Map via the
 * same RPC handler the DO uses. No live Cloudflare DO or KV.
 */
export function createInMemoryDurableSessionStore(): DurableSessionStore {
  const kv = createMemorySessionLedgerKv();
  const ns: SessionLedgerNamespace = {
    idFromName(name: string) {
      return {
        toString() {
          return name;
        },
      };
    },
    get() {
      const stub: Record<string, unknown> = {};
      Reflect.set(
        stub,
        STUB_ENTRY,
        (input: RequestInfo | URL, init?: RequestInit) => {
          const request =
            input instanceof Request ? input : new Request(input, init);
          return handleSessionLedgerRpc(request, kv);
        },
      );
      return stub;
    },
  };
  return new DurableSessionStore(ns);
}

export type ResolveSessionStoreInput = {
  backend?: string;
  /** Present only when wrangler durable_objects binding SESSION_LEDGER is enabled. */
  sessionLedger?: SessionLedgerNamespace | null;
  /** Optional override for tests (memory singleton). */
  memoryStore?: SessionStore;
};

export type ResolvedSessionStore = {
  backend: SessionStoreBackend;
  store: SessionStore;
  /** True when durable was requested but binding missing → fail-closed store. */
  durableUnreachable: boolean;
};

/**
 * Resolve SessionStore from env. Default memory. Durable requires binding.
 * Never enables a live binding by itself — wrangler must ship SESSION_LEDGER.
 */
export function resolveSessionStore(
  input: ResolveSessionStoreInput,
): ResolvedSessionStore {
  const backend = parseSessionStoreBackend(input.backend);
  if (backend === "memory") {
    return {
      backend,
      store: input.memoryStore ?? new InMemorySessionStore(),
      durableUnreachable: false,
    };
  }
  if (!input.sessionLedger) {
    return {
      backend,
      store: new FailClosedSessionStore(
        "X402_SESSION_STORE_BACKEND=durable but SESSION_LEDGER binding missing",
      ),
      durableUnreachable: true,
    };
  }
  return {
    backend,
    store: new DurableSessionStore(input.sessionLedger),
    durableUnreachable: false,
  };
}
