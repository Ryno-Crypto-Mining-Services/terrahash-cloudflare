/**
 * Map a CDP facilitator settle attempt into Autopilot wire evidence (TA-218).
 *
 * Trusted evidence path: Autopilot intake must call
 * `CdpSettleEvidence.from_facilitator_receipt` with these fields. This mapper
 * does not set a Worker-local "verified" flag that Autopilot would trust —
 * sealing happens on the Autopilot side only.
 */

import {
  assertValidSettleEvidenceWire,
  SETTLE_EVIDENCE_SCHEMA_VERSION,
  usdMoneyToAtomicUsdc,
  type SettleStatus,
  type WorkerSettleEvidenceWire,
} from "./settle-evidence";

/**
 * Facilitator settle receipt fields the Worker observes after verify→handler→settle.
 * Shape is intentionally loose so offline mocks and live CDP responses both map.
 */
export type FacilitatorSettleReceipt = {
  /** Facilitator settle identity — required for confirmed grants. */
  settleId?: string | null;
  /** On-chain tx hash when present (optional provenance). */
  transaction?: string | null;
  transactionHash?: string | null;
  txHash?: string | null;
  network?: string | null;
  success?: boolean | null;
  /** When true / omitted with success, treat as confirmed; explicit override wins. */
  settleStatus?: SettleStatus | null;
  /** Opaque facilitator error / timeout marker for unknown vs failed. */
  status?: string | null;
};

export type MapSettleEvidenceInput = {
  receipt: FacilitatorSettleReceipt;
  /** CAIP-2 network expected for this resource (e.g. eip155:84532). */
  network: string;
  /** x402 Money string for the resource (`$0.01`). */
  price: string;
  payTo: string;
  resourceUrl: string;
  resourceId: string;
  requestId: string;
  /** Hex digest of payment payload material (unknown-path idempotency). */
  paymentPayloadDigest?: string | null;
  idempotencyKey?: string | null;
};

function normalizeTxHash(receipt: FacilitatorSettleReceipt): string | null {
  const raw =
    receipt.transactionHash ?? receipt.txHash ?? receipt.transaction ?? null;
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = String(raw).trim();
  if (value.length === 0) {
    return null;
  }
  return value.toLowerCase();
}

function normalizeSettleId(receipt: FacilitatorSettleReceipt): string | null {
  if (receipt.settleId === null || receipt.settleId === undefined) {
    return null;
  }
  const value = String(receipt.settleId).trim();
  return value.length > 0 ? value : null;
}

/**
 * Derive settle_status from an explicit field, success flag, or status token.
 * Timeouts / indeterminate facilitator replies → unknown (reconcile, no recharge).
 */
export function deriveSettleStatus(
  receipt: FacilitatorSettleReceipt,
): SettleStatus {
  if (receipt.settleStatus) {
    return receipt.settleStatus;
  }
  const statusToken = (receipt.status ?? "").trim().toLowerCase();
  if (
    statusToken === "unknown" ||
    statusToken === "timeout" ||
    statusToken === "pending"
  ) {
    return "unknown";
  }
  if (
    statusToken === "failed" ||
    statusToken === "error" ||
    statusToken === "rejected"
  ) {
    return "failed";
  }
  if (receipt.success === false) {
    return "failed";
  }
  if (receipt.success === true) {
    return "confirmed";
  }
  // Indeterminate: do not auto-confirm.
  return "unknown";
}

/**
 * Build Autopilot wire evidence from a facilitator settle receipt + resource context.
 */
export function mapFacilitatorReceiptToSettleEvidence(
  input: MapSettleEvidenceInput,
): WorkerSettleEvidenceWire {
  const settleStatus = deriveSettleStatus(input.receipt);
  const settleId = normalizeSettleId(input.receipt);
  const settleTxHash = normalizeTxHash(input.receipt);
  const network = (input.receipt.network ?? input.network).trim();

  const wire: WorkerSettleEvidenceWire = {
    schema_version: SETTLE_EVIDENCE_SCHEMA_VERSION,
    facilitator: "cdp",
    network,
    amount: usdMoneyToAtomicUsdc(input.price),
    asset: "USDC",
    pay_to: input.payTo.trim(),
    resource_url: input.resourceUrl.trim(),
    resource_id: input.resourceId.trim(),
    request_id: input.requestId.trim(),
    settle_status: settleStatus,
    settle_id: settleId,
    settle_tx_hash: settleTxHash,
    payment_payload_digest: input.paymentPayloadDigest?.trim() || null,
    idempotency_key: input.idempotencyKey?.trim() || null,
  };

  assertValidSettleEvidenceWire(wire);
  return wire;
}

/**
 * SHA-256 hex digest of canonical payment-payload material (Workers crypto).
 * Used for unknown-settle idempotency when settle_id is absent.
 */
export async function digestPaymentPayloadMaterial(
  material: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(material);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
