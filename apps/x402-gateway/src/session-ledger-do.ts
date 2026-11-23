/**
 * Session ledger Durable Object (default-off binding `SESSION_LEDGER`).
 *
 * Does not extend `cloudflare:workers` DurableObject so unit tests and
 * `tsc` stay free of a live Workers runtime import. Wrangler accepts this
 * classic constructor `(state, env)` shape when the binding is enabled.
 *
 * Production wrangler leaves the binding disabled — see docs/x402-gateway.md.
 *
 * AppSec (PR #53):
 * - L1: persisted grants never include Layer B bearer JWTs; expired rows are
 *   purged lazily on read/write and via `alarm()` when storage listing works.
 * - L2: single global `idFromName` object remains; sharding is a design
 *   follow-up (see AppSec leads doc) — not enabled here.
 */

import {
  handleSessionLedgerRpc,
  purgeExpiredGrantEntries,
  type SessionLedgerKv,
} from "./session-ledger-rpc";

/** Minimal storage surface used by the DO (compatible with DO KV storage). */
export type SessionLedgerDurableStorage = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete?(key: string): Promise<void>;
  list?(options?: {
    prefix?: string;
  }): Promise<Map<string, unknown>> | AsyncIterable<[string, unknown]>;
  setAlarm?(scheduledTime: Date | number): Promise<void>;
  getAlarm?(): Promise<number | null>;
};

export type SessionLedgerDurableState = {
  storage: SessionLedgerDurableStorage;
};

function durableStorageAsKv(
  storage: SessionLedgerDurableStorage,
): SessionLedgerKv {
  return {
    async get(key: string): Promise<string | null> {
      const value = await storage.get(key);
      if (value === undefined || value === null) {
        return null;
      }
      return typeof value === "string" ? value : String(value);
    },
    async put(key: string, value: string): Promise<void> {
      await storage.put(key, value);
    },
    async delete(key: string): Promise<void> {
      if (typeof storage.delete !== "function") {
        throw new Error("SessionLedger durable storage missing delete()");
      }
      await storage.delete(key);
    },
  };
}

async function scheduleExpiryAlarm(
  storage: SessionLedgerDurableStorage,
  expiresAtMs: number,
): Promise<void> {
  if (typeof storage.setAlarm !== "function") {
    return;
  }
  const existing =
    typeof storage.getAlarm === "function" ? await storage.getAlarm() : null;
  // Keep the soonest alarm so the earliest expiry still runs cleanup.
  if (existing !== null && existing !== undefined && existing <= expiresAtMs) {
    return;
  }
  await storage.setAlarm(expiresAtMs);
}

/**
 * Named export required when Elvis enables the SESSION_LEDGER binding.
 * Class name must match wrangler `durable_objects.bindings[].class_name`.
 */
export class SessionLedgerDO {
  readonly #kv: SessionLedgerKv;
  readonly #storage: SessionLedgerDurableStorage;

  constructor(state: SessionLedgerDurableState, _env?: unknown) {
    this.#storage = state.storage;
    this.#kv = durableStorageAsKv(state.storage);
  }

  async fetch(request: Request): Promise<Response> {
    // Clone before RPC consumes the body so we can arm an expiry alarm.
    const alarmProbe = request.method === "POST" ? request.clone() : null;
    const response = await handleSessionLedgerRpc(request, this.#kv);
    if (response.ok && alarmProbe) {
      try {
        const body = (await alarmProbe.json()) as {
          op?: string;
          input?: { expiresAtMs?: number };
        };
        if (
          body?.op === "put" &&
          typeof body.input?.expiresAtMs === "number" &&
          Number.isFinite(body.input.expiresAtMs)
        ) {
          await scheduleExpiryAlarm(this.#storage, body.input.expiresAtMs);
        }
      } catch {
        // Ignore alarm scheduling failures — lazy purge still applies.
      }
    }
    return response;
  }

  /** Cloudflare DO alarm hook — compact spent grants (keep idem) when listing works. */
  async alarm(): Promise<void> {
    if (typeof this.#storage.list !== "function") {
      return;
    }
    const listed = await this.#storage.list({ prefix: "grant:" });
    const entries: [string, string][] = [];
    if (listed instanceof Map) {
      for (const [key, value] of listed) {
        entries.push([
          key,
          typeof value === "string" ? value : String(value ?? ""),
        ]);
      }
    } else {
      for await (const [key, value] of listed as AsyncIterable<
        [string, unknown]
      >) {
        entries.push([
          key,
          typeof value === "string" ? value : String(value ?? ""),
        ]);
      }
    }
    await purgeExpiredGrantEntries(this.#kv, entries, Date.now());
  }
}

/**
 * Stable idFromName key for the single global ledger object.
 *
 * AppSec L2: this concentrates all paid-session RPC on one DO. Prefer a future
 * shard (`idFromName(jti)` + separate idempotency index) before arming under
 * load — see docs deliverable for PR #53. Do not change without Elvis OK.
 */
export const SESSION_LEDGER_OBJECT_NAME = "x402-session-ledger";
