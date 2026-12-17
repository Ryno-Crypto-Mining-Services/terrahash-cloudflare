/**
 * Session ledger Durable Object (production binding `SESSION_LEDGER`).
 *
 * Per-call Exact settle no longer uses this ledger as a product session
 * meter (no Layer B JWTs, call-cap increments, or rate-limit windows for
 * buyers). It still records spent paydigests (`put` / `getByIdempotency`)
 * and opening uncharged-failure claims so replays cannot hop the registry
 * from another isolate. Keep this class and the `session-ledger-v1`
 * migration — do not remove.
 *
 * Extends `cloudflare:workers` DurableObject and calls `super(ctx, env)` so
 * the SQLite-backed class matches the current runtime contract. Unit tests
 * alias that module to a Node stub (see vitest unit project).
 *
 * Production wrangler may still pin SESSION_LEDGER +
 * X402_SESSION_STORE_BACKEND=durable. Local/staging stay memory.
 *
 * AppSec (PR #53):
 * - L1: persisted grants never include Layer B bearer JWTs; expired rows are
 *   compacted (idem kept) on read/write and via `alarm()` when listing works.
 * - L2: single global `idFromName` object remains; sharding is a design
 *   follow-up (see AppSec leads doc) — not enabled here.
 * - Alarm reschedules to the soonest still-future `expiresAtMs` after firing.
 */

import { DurableObject } from "cloudflare:workers";
import {
  handleSessionLedgerRpc,
  purgeExpiredGrantEntries,
  purgeExpiredUnchargedEntries,
  type SessionLedgerKv,
} from "./session-ledger-rpc";
import { UNCHARGED_COUNTER_TTL_MS } from "./session-ledger-ops";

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
  nowMs: number = Date.now(),
): Promise<void> {
  if (typeof storage.setAlarm !== "function") {
    return;
  }
  const existing =
    typeof storage.getAlarm === "function" ? await storage.getAlarm() : null;
  // Keep a still-pending sooner alarm. Ignore past/stale alarms (already fired).
  if (
    existing !== null &&
    existing !== undefined &&
    existing > nowMs &&
    existing <= expiresAtMs
  ) {
    return;
  }
  await storage.setAlarm(expiresAtMs);
}

/**
 * Named export required when Elvis enables the SESSION_LEDGER binding.
 * Class name must match wrangler `durable_objects.bindings[].class_name`.
 */
export class SessionLedgerDO extends DurableObject<unknown> {
  readonly #kv: SessionLedgerKv;
  readonly #storage: SessionLedgerDurableStorage;
  /**
   * Serialize fetch + alarm across awaits (AppSec Lead 1 / N3). Head-of-line
   * blocking under a hung storage op is accepted for correctness. Runtime
   * input gates still apply via the DurableObject base; this chain is
   * defense in depth against unlocked RMW — not a fairness scheduler.
   */
  #exclusiveChain: Promise<unknown> = Promise.resolve();

  constructor(ctx: SessionLedgerDurableState, env: unknown = {}) {
    super(ctx as unknown as DurableObjectState, env);
    this.#storage = ctx.storage;
    this.#kv = durableStorageAsKv(ctx.storage);
  }

  #runExclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#exclusiveChain.then(run, run);
    this.#exclusiveChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async fetch(request: Request): Promise<Response> {
    return this.#runExclusive(async () => {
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
          } else if (body?.op === "claimUnchargedFailure") {
            await scheduleExpiryAlarm(
              this.#storage,
              Date.now() + UNCHARGED_COUNTER_TTL_MS,
            );
          }
        } catch {
          // Ignore alarm scheduling failures — lazy purge still applies.
        }
      }
      return response;
    });
  }

  /** Cloudflare DO alarm hook — compact spent grants (keep idem) when listing works. */
  async alarm(): Promise<void> {
    await this.#runExclusive(async () => {
      if (typeof this.#storage.list !== "function") {
        return;
      }
      const nowMs = Date.now();
      const entries = await listStorageEntries(this.#storage, "grant:");
      await purgeExpiredGrantEntries(this.#kv, entries, nowMs);
      const uncharged = await listStorageEntries(this.#storage, "uncharged:");
      await purgeExpiredUnchargedEntries(this.#kv, uncharged, nowMs);
      const remaining = await listStorageEntries(this.#storage, "grant:");
      const remainingUncharged = await listStorageEntries(
        this.#storage,
        "uncharged:",
      );
      let nextExpiry: number | null = null;
      for (const [, raw] of remaining) {
        try {
          const grant = JSON.parse(raw) as { expiresAtMs?: number };
          if (
            typeof grant.expiresAtMs === "number" &&
            Number.isFinite(grant.expiresAtMs) &&
            grant.expiresAtMs > nowMs
          ) {
            if (nextExpiry === null || grant.expiresAtMs < nextExpiry) {
              nextExpiry = grant.expiresAtMs;
            }
          }
        } catch {
          // Skip corrupt rows; purge already deleted unparseable grant keys.
        }
      }
      for (const [, raw] of remainingUncharged) {
        try {
          const counter = JSON.parse(raw) as { expiresAtMs?: number };
          if (
            typeof counter.expiresAtMs === "number" &&
            Number.isFinite(counter.expiresAtMs) &&
            counter.expiresAtMs > nowMs
          ) {
            if (nextExpiry === null || counter.expiresAtMs < nextExpiry) {
              nextExpiry = counter.expiresAtMs;
            }
          }
        } catch {
          // Skip corrupt rows; purge already deleted unparseable counters.
        }
      }
      if (nextExpiry !== null) {
        await scheduleExpiryAlarm(this.#storage, nextExpiry, nowMs);
      }
    });
  }
}

async function listStorageEntries(
  storage: SessionLedgerDurableStorage,
  prefix: string,
): Promise<[string, string][]> {
  if (typeof storage.list !== "function") {
    return [];
  }
  const listed = await storage.list({ prefix });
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
  return entries;
}

/**
 * Stable idFromName key for the single global ledger object.
 *
 * AppSec L2: this concentrates all paid-session RPC on one DO. Prefer a future
 * shard (`idFromName(jti)` + separate idempotency index) before arming under
 * load — see docs deliverable for PR #53. Do not change without Elvis OK.
 */
export const SESSION_LEDGER_OBJECT_NAME = "x402-session-ledger";
