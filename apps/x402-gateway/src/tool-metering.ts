/**
 * Elvis metering decision (2026-12-14).
 *
 * `CHARGE_ANY_DISPATCHED_CALL` defaults to false: a dispatched tools/call that
 * returns a JSON-RPC error or `isError: true` result in the validation or
 * upstream-unavailable category does not consume a session call and does not
 * settle the opening payment. Successful tool results are still charged.
 * Rate-limit stamps are kept on that refund.
 *
 * `UNCHARGED_FAILURE_CAP` is the per-session cap on those uncharged failures
 * (default 10). Once a session reaches the cap, further failures of that kind
 * are charged like successful calls: the unit is kept, and an opening call
 * settles. Flip `CHARGE_ANY_DISPATCHED_CALL` to true to charge every
 * dispatched call, which is the previous behavior.
 */

export const CHARGE_ANY_DISPATCHED_CALL = false;

/** Free validation / upstream-unavailable failures allowed per session. */
export const UNCHARGED_FAILURE_CAP = 10;

export type RefundableToolCategory = "validation" | "upstream-unavailable";

let chargeAnyOverride: boolean | undefined;
let capOverride: number | undefined;

export function chargeAnyDispatchedCall(): boolean {
  return chargeAnyOverride ?? CHARGE_ANY_DISPATCHED_CALL;
}

export function unchargedFailureCap(): number {
  return capOverride ?? UNCHARGED_FAILURE_CAP;
}

/** Test-only. Production reads the constants above. */
export function setToolMeteringForTests(input?: {
  chargeAnyDispatchedCall?: boolean;
  unchargedFailureCap?: number;
}): void {
  if (!input) {
    chargeAnyOverride = undefined;
    capOverride = undefined;
    return;
  }
  if (input.chargeAnyDispatchedCall !== undefined) {
    chargeAnyOverride = input.chargeAnyDispatchedCall;
  }
  if (input.unchargedFailureCap !== undefined) {
    capOverride = input.unchargedFailureCap;
  }
}

export function paidMcpMeteringSentence(): string {
  if (chargeAnyDispatchedCall()) {
    return "Every dispatched tool call is charged, including validation and upstream errors.";
  }
  return (
    "Validation and upstream-unavailable tool errors are not charged and do not settle the opening payment, " +
    `up to ${unchargedFailureCap()} uncharged failures per session; further failures of that kind are charged like successful calls. ` +
    "Rate-limit stamps are kept on every attempt."
  );
}

/**
 * Upstream ToolError text is `[{category}] {public_message}`. Only that
 * prefix is trusted. Buyer-controlled text later in the message, and any
 * nested `category` field, do not classify the call.
 */
const REFUNDABLE_PREFIX = /^\[(validation|unavailable)\](?:\s|$)/;

function categoryFromPrefix(text: string): RefundableToolCategory | null {
  const match = REFUNDABLE_PREFIX.exec(text.trimStart());
  if (!match) {
    return null;
  }
  if (match[1] === "validation") {
    return "validation";
  }
  return "upstream-unavailable";
}

function firstContentText(content: unknown): string | null {
  if (!Array.isArray(content)) {
    return null;
  }
  for (const item of content) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const text = (item as Record<string, unknown>).text;
    if (typeof text === "string") {
      return text;
    }
  }
  return null;
}

/**
 * Categories that are not charged while the session is under
 * {@link UNCHARGED_FAILURE_CAP}. Other JSON-RPC / isError results stay charged.
 * JSON-RPC -32602 is invalid params and counts as validation. An isError
 * result counts only when its first content text carries the upstream prefix.
 */
export function refundableToolErrorCategory(
  payload: Record<string, unknown>,
): RefundableToolCategory | null {
  if (payload.jsonrpc !== "2.0") {
    return null;
  }
  const error = payload.error;
  if (error && typeof error === "object" && !Array.isArray(error)) {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string") {
      const fromPrefix = categoryFromPrefix(record.message);
      if (fromPrefix) {
        return fromPrefix;
      }
    }
    if (record.code === -32602) {
      return "validation";
    }
    return null;
  }
  const result = payload.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  const resultRecord = result as Record<string, unknown>;
  if (resultRecord.isError !== true) {
    return null;
  }
  const text = firstContentText(resultRecord.content);
  if (!text) {
    return null;
  }
  return categoryFromPrefix(text);
}
