/**
 * Worker → Autopilot CDP settle-evidence wire contract (TA-218).
 *
 * Autopilot seals confirmed grants via
 * `CdpSettleEvidence.from_facilitator_receipt(...)`. This module owns the
 * JSON shape the Worker emits; it does **not** call Autopilot, mint MG JWTs,
 * or keep a durable ledger.
 *
 * Product settle registration is gated by dual TA-221 flags. Live reporting
 * remains default-off via the entitlement client.
 */

/** Wire schema version for Autopilot intake. Bump only with sibling contract. */
export const SETTLE_EVIDENCE_SCHEMA_VERSION = 1 as const;

export type SettleStatus = "confirmed" | "unknown" | "failed";

export type WorkerSettleEvidenceWire = {
  schema_version: typeof SETTLE_EVIDENCE_SCHEMA_VERSION;
  facilitator: "cdp";
  network: string;
  /** Atomic USDC units as a decimal string (e.g. "$0.01" → "10000"). */
  amount: string;
  asset: "USDC";
  pay_to: string;
  resource_url: string;
  resource_id: string;
  request_id: string;
  settle_status: SettleStatus;
  /** Required when settle_status is confirmed (Autopilot payment_id key). */
  settle_id: string | null;
  /** Optional provenance; never the sole confirmed payment_id material. */
  settle_tx_hash: string | null;
  /** Idempotency material for unknown/failed paths when settle_id absent. */
  payment_payload_digest: string | null;
  /**
   * Optional. Autopilot ignores caller keys for confirmed settles and derives
   * from payment_id; unknown/failed may use this or recompute from material.
   */
  idempotency_key: string | null;
};

/** USDC on Base / Base Sepolia uses 6 decimals. */
export const USDC_DECIMALS = 6;

/**
 * Convert an x402 Money string (`$0.01`) to atomic USDC units (`10000`).
 */
export function usdMoneyToAtomicUsdc(price: string): string {
  const match = /^\$(\d+)(?:\.(\d{1,6}))?$/.exec(price.trim());
  if (!match) {
    throw new Error(`invalid USD money string for atomic conversion: ${price}`);
  }
  const whole = BigInt(match[1] ?? "0");
  const fracRaw = match[2] ?? "";
  if (fracRaw.length > USDC_DECIMALS) {
    throw new Error(`USD fraction exceeds ${USDC_DECIMALS} decimals: ${price}`);
  }
  const fracPadded = fracRaw.padEnd(USDC_DECIMALS, "0");
  const atomic =
    whole * 10n ** BigInt(USDC_DECIMALS) + BigInt(fracPadded || "0");
  if (atomic < 1n) {
    throw new Error(`atomic USDC amount must be >= 1: ${price}`);
  }
  return atomic.toString();
}

export function isSettleStatus(value: string): value is SettleStatus {
  return value === "confirmed" || value === "unknown" || value === "failed";
}

/**
 * Validate wire payload before reporting. Confirmed requires settle_id.
 * Does not authenticate — Autopilot seals via from_facilitator_receipt.
 */
export function assertValidSettleEvidenceWire(
  wire: WorkerSettleEvidenceWire,
): void {
  if (wire.schema_version !== SETTLE_EVIDENCE_SCHEMA_VERSION) {
    throw new Error(
      `unsupported settle evidence schema_version: ${wire.schema_version}`,
    );
  }
  if (wire.facilitator !== "cdp") {
    throw new Error("settle evidence facilitator must be 'cdp'");
  }
  if (!isSettleStatus(wire.settle_status)) {
    throw new Error(`invalid settle_status: ${wire.settle_status}`);
  }
  for (const field of [
    "network",
    "amount",
    "asset",
    "pay_to",
    "resource_url",
    "resource_id",
    "request_id",
  ] as const) {
    const value = wire[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`settle evidence ${field} is required`);
    }
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(wire.pay_to)) {
    throw new Error("settle evidence pay_to must be a 0x EVM address");
  }
  if (!/^[1-9][0-9]*$/.test(wire.amount)) {
    throw new Error(
      "settle evidence amount must be a positive atomic integer string",
    );
  }
  if (wire.settle_status === "confirmed") {
    if (!wire.settle_id || wire.settle_id.trim().length === 0) {
      throw new Error("confirmed settle evidence requires settle_id");
    }
  }
}

/** Stable JSON for Autopilot intake (sorted keys, no whitespace variance). */
export function serializeSettleEvidenceWire(
  wire: WorkerSettleEvidenceWire,
): string {
  assertValidSettleEvidenceWire(wire);
  return JSON.stringify(wire, Object.keys(wire).sort());
}
