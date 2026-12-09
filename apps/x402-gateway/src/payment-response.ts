/**
 * Build x402 v2 ``PAYMENT-RESPONSE`` from a Gate 2 session settle_ref.
 *
 * Layer B JWT already carries ``settle_ref`` as ``tx:0x…``. Buyers (Autopilot
 * paid probe) treat ``PAYMENT-RESPONSE`` / ``X-PAYMENT-RESPONSE`` as the only
 * authoritative settle proof for spend commit and staging demo-stale pass.
 * Emit the protocol header from the same verified tx — never invent a hash.
 */

import { encodePaymentResponseHeader } from "@x402/core/http";
import type { Network, SettleResponse } from "@x402/core/types";
import { normalizeTxHash } from "./settle-evidence-mapper";

export const PAYMENT_RESPONSE_HEADER = "PAYMENT-RESPONSE";

const CAIP10_TAIL_RE = /:(0x[0-9a-fA-F]{40})$/;
const CAIP2_NETWORK_RE = /^[a-z0-9]+:[a-zA-Z0-9.-]+$/;

/**
 * Extract a bare EVM address from CAIP-10 ``eip155:…:0x…`` or a raw ``0x`` address.
 */
export function payerAddressForSettleResponse(
  payer: string | undefined,
): string | undefined {
  if (!payer) {
    return undefined;
  }
  const trimmed = payer.trim();
  const caip = CAIP10_TAIL_RE.exec(trimmed);
  if (caip) {
    return caip[1];
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function asCaip2Network(network: string): Network | null {
  const trimmed = network.trim();
  if (!CAIP2_NETWORK_RE.test(trimmed)) {
    return null;
  }
  return trimmed as Network;
}

/**
 * Encode ``PAYMENT-RESPONSE`` from ``tx:{hash}`` settle_ref + network.
 * Returns ``null`` when settle_ref is missing/malformed (do not invent).
 */
export function encodePaymentResponseFromSettleRef(input: {
  settleRef: string;
  network: string;
  payer?: string;
}): string | null {
  const settleRef = input.settleRef.trim();
  if (!settleRef.toLowerCase().startsWith("tx:")) {
    return null;
  }
  const tx = normalizeTxHash({ transaction: settleRef.slice(3) });
  if (!tx) {
    return null;
  }
  const network = asCaip2Network(input.network);
  if (!network) {
    return null;
  }
  const settle: SettleResponse = {
    success: true,
    transaction: tx,
    network,
  };
  const payer = payerAddressForSettleResponse(input.payer);
  if (payer) {
    settle.payer = payer;
  }
  return encodePaymentResponseHeader(settle);
}
