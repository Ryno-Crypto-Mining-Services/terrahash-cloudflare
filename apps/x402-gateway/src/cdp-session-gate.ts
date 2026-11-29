/**
 * CDP Path B payment gate for paid session routes (Gate 2 / paid MCP).
 *
 * Unpaid → 402 challenge (JSON body + PAYMENT-REQUIRED header).
 * Paid → decode PAYMENT-SIGNATURE → verify → settle via CDP facilitator →
 * SessionPaymentProof with settleRef `tx:{hash}` (TA-250). No homemade
 * facilitator. Mainnet refuse. Malformed tx → fail closed (no invented id).
 */

import { createFacilitatorConfig } from "@coinbase/x402";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
} from "@x402/core/http";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, SettleResponse } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import type { CdpRuntimeConfig } from "./env";
import { NETWORK_BASE_MAINNET } from "./env";
import { jsonResponse } from "./response";
import type { PaidRouteRow } from "./paid-routes";
import type {
  SessionPaymentGate,
  SessionPaymentProof,
} from "./session-handler";
import {
  normalizeTxHash,
  type FacilitatorSettleReceipt,
} from "./settle-evidence-mapper";

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";

type SessionServerCache = {
  fingerprint: string;
  server: x402ResourceServer;
  ready: Promise<void>;
};

let sessionServerCache: SessionServerCache | null = null;

/**
 * Isolate-memoized settle proofs keyed by PAYMENT-SIGNATURE material.
 * AppSec PR #76 L1: after a successful on-chain settle, grant/entitlement/store
 * can still 503. Retries must not re-settle the same payload — return the
 * cached proof so entitlement/store can be retried without a second settle.
 */
const SETTLED_PROOF_CACHE_CAP = 256;
const settledProofBySignature = new Map<string, SessionPaymentProof>();

function rememberSettledProof(
  signatureHeader: string,
  proof: SessionPaymentProof,
): void {
  if (settledProofBySignature.size >= SETTLED_PROOF_CACHE_CAP) {
    const oldest = settledProofBySignature.keys().next().value;
    if (oldest !== undefined) {
      settledProofBySignature.delete(oldest);
    }
  }
  settledProofBySignature.set(signatureHeader, proof);
}

function configFingerprint(config: CdpRuntimeConfig): string {
  return [
    config.apiKeyId,
    config.payToAddress,
    config.network,
    config.facilitatorEndpoint,
  ].join("|");
}

/**
 * Isolate-memoized resource server for session verify/settle (CDP Path B).
 * Cleared in tests via {@link resetSessionCdpServerCacheForTests}.
 */
export async function getOrCreateSessionCdpServer(
  config: CdpRuntimeConfig,
): Promise<x402ResourceServer> {
  if (config.network === NETWORK_BASE_MAINNET) {
    throw new Error("session CDP settle refused on Base mainnet");
  }
  const fingerprint = configFingerprint(config);
  if (sessionServerCache?.fingerprint === fingerprint) {
    await sessionServerCache.ready;
    return sessionServerCache.server;
  }

  const facilitatorConfig = createFacilitatorConfig(
    config.apiKeyId,
    config.apiKeySecret,
  );
  const facilitatorClient = new HTTPFacilitatorClient({
    url: config.facilitatorEndpoint,
    createAuthHeaders: facilitatorConfig.createAuthHeaders,
  });
  const server = new x402ResourceServer(facilitatorClient).register(
    config.network,
    new ExactEvmScheme(),
  );
  const ready = server.initialize();
  sessionServerCache = { fingerprint, server, ready };
  try {
    await ready;
  } catch (error) {
    sessionServerCache = null;
    throw error;
  }
  return server;
}

/** Test-only: clear isolate memo (resource server + settle-proof cache). */
export function resetSessionCdpServerCacheForTests(): void {
  sessionServerCache = null;
  settledProofBySignature.clear();
}

export function paidSessionResourcePath(input: {
  kind: string;
  slug: string;
}): string {
  return `/v1/paid/${input.kind}/${input.slug}`;
}

export function serverAuthoredSessionResourceUrl(
  request: Request,
  row: PaidRouteRow,
): string {
  const path = paidSessionResourcePath(row);
  try {
    const parsed = new URL(request.url);
    parsed.pathname = path;
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return `https://terrahash-x402.local${path}`;
  }
}

/**
 * Normalize facilitator / payload payer to CAIP-10 (`eip155:…:0x…`).
 * Rejects pipe characters (AppSec idempotency delimiter).
 */
export function normalizePayerCaip10(
  network: string,
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = String(raw).trim();
  if (!value || value.includes("|")) {
    return null;
  }
  const lower = value.toLowerCase();
  if (lower.startsWith(`${network.toLowerCase()}:`)) {
    const address = lower.slice(network.length + 1);
    if (!EVM_ADDRESS_RE.test(address)) {
      return null;
    }
    return `${network.toLowerCase()}:${address.toLowerCase()}`;
  }
  if (!EVM_ADDRESS_RE.test(value)) {
    return null;
  }
  return `${network.toLowerCase()}:${value.toLowerCase()}`;
}

function payerFromPaymentPayload(
  network: string,
  payload: PaymentPayload,
): string | null {
  const body = payload.payload;
  if (!body || typeof body !== "object") {
    return null;
  }
  const auth = (body as Record<string, unknown>).authorization;
  if (!auth || typeof auth !== "object") {
    return null;
  }
  const from = (auth as Record<string, unknown>).from;
  return typeof from === "string" ? normalizePayerCaip10(network, from) : null;
}

function challenge402(
  row: PaidRouteRow,
  requestId: string,
  paymentRequiredHeader?: string,
): Response {
  const headers: HeadersInit = {};
  if (paymentRequiredHeader) {
    headers["PAYMENT-REQUIRED"] = paymentRequiredHeader;
  }
  return jsonResponse(
    {
      error: "payment_required",
      accepts: {
        scheme: "exact",
        network: row.network,
        price: row.price,
        resource: paidSessionResourcePath(row),
        description: `Session access to ${row.kind}/${row.slug}`,
      },
      session: {
        window_seconds: row.sessionWindowSeconds,
        call_cap: row.sessionCallCap,
        rate_limit: row.sessionRateLimit,
      },
    },
    402,
    requestId,
    headers,
  );
}

function paymentUnavailable(requestId: string): Response {
  return jsonResponse(
    {
      error: "payment_unavailable",
      message: "Payment path is not available.",
    },
    503,
    requestId,
  );
}

function extractPaymentSignature(request: Request): string | null {
  return (
    request.headers.get(PAYMENT_SIGNATURE_HEADER)?.trim() ||
    request.headers.get("payment-signature")?.trim() ||
    null
  );
}

/**
 * Build SessionPaymentProof from a successful CDP settle.
 * Requires a valid EVM tx → `tx:{hash}` (never invent settle_id).
 */
export function sessionProofFromSettle(input: {
  settle: SettleResponse;
  network: string;
  paymentPayload: PaymentPayload;
  verifyPayer?: string | null;
}): SessionPaymentProof | { error: "invalid_tx" | "invalid_payer" } {
  const receipt: FacilitatorSettleReceipt = {
    success: input.settle.success,
    transaction: input.settle.transaction,
    network: input.settle.network,
    amount: input.settle.amount ?? null,
  };
  const tx = normalizeTxHash(receipt);
  if (!tx) {
    return { error: "invalid_tx" };
  }
  const settleRef = `tx:${tx}`;
  const payer =
    normalizePayerCaip10(input.network, input.settle.payer) ||
    normalizePayerCaip10(input.network, input.verifyPayer) ||
    payerFromPaymentPayload(input.network, input.paymentPayload);
  if (!payer) {
    return { error: "invalid_payer" };
  }
  return {
    payer,
    settleRef,
    // Same on-chain settle → same session (idempotent replay).
    idempotencyKey: settleRef,
    grantId: settleRef,
  };
}

export type CdpSessionPaymentGateOptions = {
  config: CdpRuntimeConfig;
  /** Injected for tests; defaults to isolate-memoized CDP resource server. */
  getServer?: (config: CdpRuntimeConfig) => Promise<x402ResourceServer>;
};

/**
 * CDP Path B SessionPaymentGate: challenge unpaid; verify+settle paid.
 * Refuses Base mainnet. Does not free-forward.
 */
export function createCdpSessionPaymentGate(
  options: CdpSessionPaymentGateOptions,
): SessionPaymentGate {
  const getServer = options.getServer ?? getOrCreateSessionCdpServer;

  return {
    async requirePayment({ request, row, requestId }) {
      if (options.config.network === NETWORK_BASE_MAINNET) {
        return paymentUnavailable(requestId);
      }
      if (row.network === NETWORK_BASE_MAINNET) {
        return paymentUnavailable(requestId);
      }
      if (row.network !== options.config.network) {
        return paymentUnavailable(requestId);
      }

      const signatureHeader = extractPaymentSignature(request);
      // PR #76 L1: prior successful settle for this signature → reuse proof
      // (no second facilitator settle / server init) so grant can retry.
      if (signatureHeader) {
        const cachedProof = settledProofBySignature.get(signatureHeader);
        if (cachedProof) {
          return cachedProof;
        }
      }

      let server: x402ResourceServer;
      try {
        server = await getServer(options.config);
      } catch {
        return paymentUnavailable(requestId);
      }

      const resourceUrl = serverAuthoredSessionResourceUrl(request, row);
      const resourcePath = paidSessionResourcePath(row);

      const requirements = await server.buildPaymentRequirements({
        scheme: "exact",
        payTo: options.config.payToAddress,
        price: row.price,
        network: row.network,
        maxTimeoutSeconds: 300,
      });

      if (!signatureHeader) {
        const paymentRequired = await server.createPaymentRequiredResponse(
          requirements,
          {
            url: resourceUrl,
            description: `Session access to ${row.kind}/${row.slug}`,
            mimeType: "application/json",
          },
          "Payment required",
        );
        return challenge402(
          row,
          requestId,
          encodePaymentRequiredHeader(paymentRequired),
        );
      }

      let paymentPayload: PaymentPayload;
      try {
        paymentPayload = decodePaymentSignatureHeader(signatureHeader);
      } catch {
        return challenge402(row, requestId);
      }

      const matched = server.findMatchingRequirements(
        requirements,
        paymentPayload,
      );
      if (!matched) {
        return challenge402(row, requestId);
      }

      const transportContext = {
        request: {
          path: resourcePath,
          method: "POST",
        },
      };

      let verifyResult: { isValid: boolean; payer?: string };
      try {
        verifyResult = await server.verifyPayment(
          paymentPayload,
          matched,
          undefined,
          transportContext,
        );
      } catch {
        return paymentUnavailable(requestId);
      }
      if (!verifyResult.isValid) {
        return challenge402(row, requestId);
      }

      let settle: SettleResponse;
      try {
        settle = await server.settlePayment(
          paymentPayload,
          matched,
          undefined,
          transportContext,
        );
      } catch {
        return paymentUnavailable(requestId);
      }

      if (!settle.success) {
        return challenge402(row, requestId);
      }

      const proof = sessionProofFromSettle({
        settle,
        network: row.network,
        paymentPayload,
        verifyPayer: verifyResult.payer ?? null,
      });
      if ("error" in proof) {
        // Buyer may have paid on-chain but we refuse grants without a valid
        // tx:{hash} settle_ref (AppSec: do not invent settle_id).
        return paymentUnavailable(requestId);
      }
      rememberSettledProof(signatureHeader, proof);
      return proof;
    },
  };
}
