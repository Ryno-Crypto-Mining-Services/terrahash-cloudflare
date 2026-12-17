/**
 * Elvis metering decision (2026-12-16): per-call Exact settle.
 *
 * `CHARGE_ANY_DISPATCHED_CALL` defaults to false: a dispatched tools/call that
 * returns a JSON-RPC error or `isError: true` result in the validation or
 * upstream-unavailable category does not settle that payment while under
 * `UNCHARGED_FAILURE_CAP` (durable claim per paydigest). Past the cap, those
 * results settle like any other dispatch. Successful tool results always
 * settle their own payment. Session call caps are not product meters; the
 * ledger only records spent paydigests and uncharged claims.
 */

export const CHARGE_ANY_DISPATCHED_CALL = false;

/** Max uncharged refundable failures per paydigest before settle. */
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
    "Validation and upstream-unavailable tool errors are not charged while under the per-payment uncharged cap; " +
    "past that cap they settle. Every other dispatched tools/call settles its own payment."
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
