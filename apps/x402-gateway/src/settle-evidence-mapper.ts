/**
 * Map a CDP facilitator settle attempt into Autopilot wire evidence (TA-218/TA-229).
 *
 * Trusted evidence path: Autopilot intake must call
 * `CdpSettleEvidence.from_facilitator_receipt` with these fields. This mapper
 * does not set a Worker-local "verified" flag that Autopilot would trust —
 * sealing happens on the Autopilot side only.
 *
 * AppSec (TA-229): configured network is authoritative; failure indicators win
 * over settleStatus; prefer receipt amount/payTo when present.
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
  /** Settled atomic amount or `$` money string when facilitator returns it. */
  amount?: string | null;
  /** Settled payee when facilitator/chain returns it. */
  payTo?: string | null;
  pay_to?: string | null;
  success?: boolean | null;
  /** Explicit status; overridden by failure indicators (TA-229 Lead 4). */
  settleStatus?: SettleStatus | null;
  /** Opaque facilitator error / timeout marker for unknown vs failed. */
  status?: string | null;
};

export type MapSettleEvidenceInput = {
  receipt: FacilitatorSettleReceipt;
  /** CAIP-2 network expected for this resource (e.g. eip155:84532). */
  network: string;
  /** x402 Money string for the resource (`$0.01`) when receipt omits amount. */
  price: string;
  /** Configured pay-to when receipt omits payee. */
  payTo: string;
  resourceUrl: string;
  resourceId: string;
  requestId: string;
  /** Hex digest of payment payload material (unknown-path idempotency). */
  paymentPayloadDigest?: string | null;
  idempotencyKey?: string | null;
};

/** EVM tx hash: 0x + 64 hex (AppSec PR #45 Lead 1). */
const EVM_TX_HASH_RE = /^0x[0-9a-f]{64}$/;

/**
 * Normalize facilitator tx fields to lowercase 0x+64 hex, or null.
 * Rejects empty / malformed values so they cannot become Autopilot grant keys.
 */
export function normalizeTxHash(
  receipt: FacilitatorSettleReceipt,
): string | null {
  const raw =
    receipt.transactionHash ?? receipt.txHash ?? receipt.transaction ?? null;
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = String(raw).trim().toLowerCase();
  if (!EVM_TX_HASH_RE.test(value)) {
    return null;
  }
  return value;
}

function normalizeSettleId(receipt: FacilitatorSettleReceipt): string | null {
  if (receipt.settleId === null || receipt.settleId === undefined) {
    return null;
  }
  const value = String(receipt.settleId).trim();
  return value.length > 0 ? value : null;
}

/**
 * Canonical settle_id for Autopilot payment_id (`cdp:{caip2}:settle:{id}`).
 *
 * When a valid EVM tx hash is present, always key as `tx:{hash}` — even if an
 * explicit facilitator `settleId` also appears. That closes the Autopilot #58 /
 * PR #45 Lead 2 dual-grant shape (same settlement reported once with settleId
 * and once as tx-only → two payment_ids).
 *
 * Without a valid tx, fall back to explicit `settleId`. @x402/core
 * `SettleResponse` has no settleId field; CDP Path B therefore relies on the
 * tx-derived form when the facilitator returns success+transaction only.
 *
 * Returns null when neither a valid tx nor settleId is present (unknown path).
 */
export function resolveFacilitatorSettleId(
  receipt: FacilitatorSettleReceipt,
): string | null {
  const tx = normalizeTxHash(receipt);
  if (tx) {
    return `tx:${tx}`;
  }
  return normalizeSettleId(receipt);
}

function normalizeCaip2Network(network: string): string {
  return network.trim().toLowerCase();
}

/**
 * Configured network is authoritative (TA-229 Lead 2).
 * Receipt may omit network; if present it must match configured CAIP-2.
 */
export function resolveEvidenceNetwork(
  configured: string,
  receiptNetwork: string | null | undefined,
): string {
  const expected = normalizeCaip2Network(configured);
  if (!expected) {
    throw new Error("configured network is required for settle evidence");
  }
  if (receiptNetwork === null || receiptNetwork === undefined) {
    return expected;
  }
  const fromReceipt = normalizeCaip2Network(String(receiptNetwork));
  if (!fromReceipt) {
    return expected;
  }
  if (fromReceipt !== expected) {
    throw new Error(
      `receipt network ${fromReceipt} does not match configured network ${expected}`,
    );
  }
  return expected;
}

function looksLikeFailure(receipt: FacilitatorSettleReceipt): boolean {
  if (receipt.success === false) {
    return true;
  }
  const statusToken = (receipt.status ?? "").trim().toLowerCase();
  return (
    statusToken === "failed" ||
    statusToken === "error" ||
    statusToken === "rejected"
  );
}

function looksLikeUnknown(receipt: FacilitatorSettleReceipt): boolean {
  const statusToken = (receipt.status ?? "").trim().toLowerCase();
  return (
    statusToken === "unknown" ||
    statusToken === "timeout" ||
    statusToken === "pending"
  );
}

/**
 * Derive settle_status from success / status tokens / settleStatus.
 * Failure indicators win over settleStatus (TA-229 Lead 4).
 * Timeouts / indeterminate → unknown (reconcile, no recharge).
 */
export function deriveSettleStatus(
  receipt: FacilitatorSettleReceipt,
): SettleStatus {
  if (looksLikeFailure(receipt)) {
    return "failed";
  }
  if (looksLikeUnknown(receipt)) {
    return "unknown";
  }
  if (receipt.settleStatus) {
    // Confirmed only when no failure/unknown indicators competed above.
    return receipt.settleStatus;
  }
  if (receipt.success === true) {
    return "confirmed";
  }
  // Indeterminate: do not auto-confirm.
  return "unknown";
}

/**
 * Prefer facilitator-returned amount (atomic or `$` money); else Worker price.
 * Autopilot expectation remains the hard gate (TA-229 Lead 3).
 */
export function resolveEvidenceAmount(
  receipt: FacilitatorSettleReceipt,
  configuredPrice: string,
): string {
  const raw = receipt.amount;
  if (raw !== null && raw !== undefined && String(raw).trim().length > 0) {
    const value = String(raw).trim();
    if (value.startsWith("$")) {
      return usdMoneyToAtomicUsdc(value);
    }
    if (/^[1-9][0-9]*$/.test(value)) {
      return value;
    }
    throw new Error(`invalid receipt amount for settle evidence: ${value}`);
  }
  return usdMoneyToAtomicUsdc(configuredPrice);
}

/**
 * Prefer facilitator-returned payee; else Worker config pay-to.
 */
export function resolveEvidencePayTo(
  receipt: FacilitatorSettleReceipt,
  configuredPayTo: string,
): string {
  const raw = receipt.payTo ?? receipt.pay_to ?? null;
  if (raw !== null && raw !== undefined && String(raw).trim().length > 0) {
    return String(raw).trim();
  }
  return configuredPayTo.trim();
}

/**
 * Build Autopilot wire evidence from a facilitator settle receipt + resource context.
 *
 * Confirmed requires `settle_id` (Autopilot payment_id). Valid EVM
 * `transaction` canonicalizes to `tx:{0x+64hex}` (TA-250 / AppSec #45);
 * explicit settleId is used only when no valid tx is present. Confirmed with
 * neither valid tx nor settleId downgrades to `unknown` (no invented id;
 * malformed tx must not become a grant key).
 */
export function mapFacilitatorReceiptToSettleEvidence(
  input: MapSettleEvidenceInput,
): WorkerSettleEvidenceWire {
  let settleStatus = deriveSettleStatus(input.receipt);
  const settleTxHash = normalizeTxHash(input.receipt);
  let settleId =
    settleStatus === "confirmed"
      ? resolveFacilitatorSettleId(input.receipt)
      : normalizeSettleId(input.receipt);
  const network = resolveEvidenceNetwork(input.network, input.receipt.network);
  const amount = resolveEvidenceAmount(input.receipt, input.price);
  const payTo = resolveEvidencePayTo(input.receipt, input.payTo);

  if (settleStatus === "confirmed" && !settleId) {
    // No facilitator settle identity at all — reconcile, do not invent.
    settleStatus = "unknown";
  }

  const wire: WorkerSettleEvidenceWire = {
    schema_version: SETTLE_EVIDENCE_SCHEMA_VERSION,
    facilitator: "cdp",
    network,
    amount,
    asset: "USDC",
    pay_to: payTo,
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
