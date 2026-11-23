/**
 * Session ledger Durable Object (default-off binding `SESSION_LEDGER`).
 *
 * Does not extend `cloudflare:workers` DurableObject so unit tests and
 * `tsc` stay free of a live Workers runtime import. Wrangler accepts this
 * classic constructor `(state, env)` shape when the binding is enabled.
 *
 * Production wrangler leaves the binding disabled — see docs/x402-gateway.md.
 */

import {
  handleSessionLedgerRpc,
  type SessionLedgerKv,
} from "./session-ledger-rpc";

/** Minimal storage surface used by the DO (compatible with DO KV storage). */
export type SessionLedgerDurableStorage = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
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
  };
}

/**
 * Named export required when Elvis enables the SESSION_LEDGER binding.
 * Class name must match wrangler `durable_objects.bindings[].class_name`.
 */
export class SessionLedgerDO {
  readonly #kv: SessionLedgerKv;

  constructor(state: SessionLedgerDurableState, _env?: unknown) {
    this.#kv = durableStorageAsKv(state.storage);
  }

  async fetch(request: Request): Promise<Response> {
    return handleSessionLedgerRpc(request, this.#kv);
  }
}

/** Stable idFromName key for the single global ledger object. */
export const SESSION_LEDGER_OBJECT_NAME = "x402-session-ledger";
