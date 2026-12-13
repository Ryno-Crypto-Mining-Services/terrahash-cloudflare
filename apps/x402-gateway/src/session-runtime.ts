/**
 * Runtime wiring helpers for paid session routes (singleton store for isolate).
 */

import {
  resolveSessionStore,
  type ResolvedSessionStore,
  type SessionLedgerNamespace,
} from "./durable-session-store";
import { sessionStoreBackend, type WorkerEnv } from "./env";
import {
  createCdpSessionPaymentGate,
  resetSessionCdpServerCacheForTests,
} from "./cdp-session-gate";
import {
  createChallengeOnlyPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
} from "./session-handler";
import { InMemorySessionStore } from "./session-store";

export {
  createCdpSessionPaymentGate,
  createChallengeOnlyPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
  resetSessionCdpServerCacheForTests,
};

/** One in-memory store per isolate — used when durable backend is not selected. */
export const InMemorySessionStoreSingleton = new InMemorySessionStore();

/**
 * Resolve the SessionStore for this request/env.
 * Default: isolate memory singleton. Durable only when flag + binding present.
 */
export function resolveWorkerSessionStore(
  env: WorkerEnv,
): ResolvedSessionStore {
  return resolveSessionStore({
    backend: sessionStoreBackend(env),
    sessionLedger:
      (env.SESSION_LEDGER as SessionLedgerNamespace | undefined) ?? null,
    memoryStore: InMemorySessionStoreSingleton,
  });
}
