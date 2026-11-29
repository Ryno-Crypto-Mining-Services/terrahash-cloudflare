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
  createChallengeOnlyPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
} from "./session-handler";
import { InMemorySessionStore } from "./session-store";

export {
  createChallengeOnlyPaymentGate,
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
};

/** One in-memory store per isolate — advisory only; not durable. */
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
