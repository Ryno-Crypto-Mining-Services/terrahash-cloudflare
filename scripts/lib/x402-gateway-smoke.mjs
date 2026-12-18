/**
 * Unpaid/read-only x402 gateway deploy smoke helpers (no payment / settle).
 */

export const DEFAULT_X402_GATEWAY_BASE = "https://x402.rynocrypto.com";
export const EXPECTED_AMOUNT = "5000";
export const EXPECTED_NETWORK = "eip155:8453";
export const EXPECTED_PAYTO_SUFFIX = "cac4";
export const SMOKE_USER_AGENT =
  "Mozilla/5.0 (compatible; TerraHashGate2/1.0; +https://rynocrypto.com)";

/**
 * @param {string | undefined} headerValue
 * @returns {{ amount?: string, network?: string, payTo?: string } | null}
 */
export function decodePaymentRequiredAccept(headerValue) {
  if (!headerValue || typeof headerValue !== "string") return null;
  try {
    const json = JSON.parse(
      Buffer.from(headerValue, "base64").toString("utf8"),
    );
    const accepts = Array.isArray(json.accepts) ? json.accepts[0] : null;
    if (!accepts || typeof accepts !== "object") return null;
    return {
      amount: typeof accepts.amount === "string" ? accepts.amount : undefined,
      network:
        typeof accepts.network === "string" ? accepts.network : undefined,
      payTo: typeof accepts.payTo === "string" ? accepts.payTo : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * @param {{ amount?: string, network?: string, payTo?: string } | null} accept
 * @returns {string[]}
 */
export function validateUnpaidToolsCallAccept(accept) {
  const errors = [];
  if (!accept) {
    errors.push("PAYMENT-REQUIRED accept payload missing or unparseable");
    return errors;
  }
  if (accept.amount !== EXPECTED_AMOUNT) {
    errors.push(
      `amount expected ${EXPECTED_AMOUNT}, got ${accept.amount ?? "(missing)"}`,
    );
  }
  if (accept.network !== EXPECTED_NETWORK) {
    errors.push(
      `network expected ${EXPECTED_NETWORK}, got ${accept.network ?? "(missing)"}`,
    );
  }
  const payTo = (accept.payTo ?? "").toLowerCase();
  if (!payTo.endsWith(EXPECTED_PAYTO_SUFFIX)) {
    errors.push(
      `payTo must end with ${EXPECTED_PAYTO_SUFFIX} (case-insensitive), got ${accept.payTo ?? "(missing)"}`,
    );
  }
  return errors;
}

/**
 * @param {Headers} headers
 * @returns {string | null}
 */
export function readPaymentRequiredHeader(headers) {
  return (
    headers.get("PAYMENT-REQUIRED") || headers.get("payment-required") || null
  );
}
