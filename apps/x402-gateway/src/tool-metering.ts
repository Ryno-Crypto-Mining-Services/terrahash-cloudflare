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

const VALIDATION_CATEGORY = /\[validation\]/i;
const UNAVAILABLE_CATEGORY = /\[unavailable\]/i;

function categoryInText(text: string): RefundableToolCategory | null {
  if (VALIDATION_CATEGORY.test(text)) {
    return "validation";
  }
  if (UNAVAILABLE_CATEGORY.test(text)) {
    return "upstream-unavailable";
  }
  return null;
}

function collectText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!value || typeof value !== "object") {
    return "";
  }
  if (Array.isArray(value)) {
    return value.map(collectText).join("\n");
  }
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.text === "string") {
    parts.push(record.text);
  }
  if (typeof record.message === "string") {
    parts.push(record.message);
  }
  if (typeof record.category === "string") {
    parts.push(`[${record.category}]`);
  }
  if ("content" in record) {
    parts.push(collectText(record.content));
  }
  if ("data" in record) {
    parts.push(collectText(record.data));
  }
  return parts.join("\n");
}

/**
 * Categories that are not charged while the session is under
 * {@link UNCHARGED_FAILURE_CAP}. Other JSON-RPC / isError results stay charged.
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
    const fromText = categoryInText(collectText(record));
    if (fromText) {
      return fromText;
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
  if ((result as Record<string, unknown>).isError !== true) {
    return null;
  }
  return categoryInText(collectText(result));
}
