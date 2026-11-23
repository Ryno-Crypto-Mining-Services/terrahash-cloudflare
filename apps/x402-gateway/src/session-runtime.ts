/**
 * Runtime wiring helpers for paid session routes (singleton store for isolate).
 */

import {
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
} from "./session-handler";
import { InMemorySessionStore } from "./session-store";

export {
  createStubPaymentGate,
  handlePaidSessionRequest,
  matchPaidSessionPath,
};

/** One in-memory store per isolate — advisory only; not durable. */
export const InMemorySessionStoreSingleton = new InMemorySessionStore();
