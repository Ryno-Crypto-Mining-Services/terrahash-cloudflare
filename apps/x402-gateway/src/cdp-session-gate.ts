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
import { usdMoneyToAtomicUsdc } from "./settle-evidence";
import {
  digestPaymentPayloadMaterial,
  normalizeTxHash,
  type FacilitatorSettleReceipt,
} from "./settle-evidence-mapper";

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
const PAYDIGEST_PREFIX = "paydigest:";

type SessionServerCache = {
  fingerprint: string;
  server: x402ResourceServer;
  ready: Promise<void>;
};

let sessionServerCache: SessionServerCache | null = null;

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

/**
 * Isolate-local in-flight settle promises keyed by paydigest.
 * Serializes concurrent identical PAYMENT-SIGNATURE opens so only one CDP
 * settle runs before the grant is persisted (Copilot #76).
 */
const inflightSettlesByDigest = new Map<
  string,
  Promise<Response | SessionPaymentProof>
>();

/**
 * Successful settle proofs keyed by paydigest (cap 256). Bridges the window
 * between settle return and `store.put` so a twin request cannot re-settle.
 */
const SETTLED_PROOF_CACHE_CAP = 256;
const settledProofByDigest = new Map<string, SessionPaymentProof>();

function rememberSettledProof(
  digest: string,
  proof: SessionPaymentProof,
): void {
  if (settledProofByDigest.size >= SETTLED_PROOF_CACHE_CAP) {
    const oldest = settledProofByDigest.keys().next().value;
    if (oldest !== undefined) {
      settledProofByDigest.delete(oldest);
    }
  }
  settledProofByDigest.set(digest, proof);
}

/** Test-only: clear isolate memo (server + in-flight + settle-proof cache). */
export function resetSessionCdpServerCacheForTests(): void {
  sessionServerCache = null;
  inflightSettlesByDigest.clear();
  settledProofByDigest.clear();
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

export function extractPaymentSignature(request: Request): string | null {
  return (
    request.headers.get(PAYMENT_SIGNATURE_HEADER)?.trim() ||
    request.headers.get("payment-signature")?.trim() ||
    null
  );
}

/**
 * Stable session idempotency key from PAYMENT-SIGNATURE payload material.
 * Prefixed `paydigest:` so retries can look up a grant **before** re-settle
 * (EIP-3009 authorizations are single-use; settleRef `tx:{hash}` alone cannot
 * recover a lost response).
 */
export async function paymentPayloadIdempotencyKey(
  paymentPayload: PaymentPayload,
): Promise<string> {
  const digest = await digestPaymentPayloadMaterial(
    JSON.stringify(paymentPayload.payload ?? {}),
  );
  return `${PAYDIGEST_PREFIX}${digest}`;
}

/**
 * Decode PAYMENT-SIGNATURE and derive replay lookup keys without settling.
 * Returns null when the header is absent or malformed.
 */
export async function paymentSignatureReplayKeys(
  signatureHeader: string,
  network: string,
): Promise<{
  idempotencyKey: string;
  payer: string;
  paymentPayload: PaymentPayload;
} | null> {
  let paymentPayload: PaymentPayload;
  try {
    paymentPayload = decodePaymentSignatureHeader(signatureHeader);
  } catch {
    return null;
  }
  const payer = payerFromPaymentPayload(network, paymentPayload);
  if (!payer) {
    return null;
  }
  const idempotencyKey = await paymentPayloadIdempotencyKey(paymentPayload);
  return { idempotencyKey, payer, paymentPayload };
}

/**
 * Bind client PAYMENT-SIGNATURE resource to the server-authored session URL.
 * Path-only match is allowed; absolute URLs must match path **and** origin
 * (Copilot #76 — pathname-only would accept a foreign host).
 */
export function paymentResourceBoundToSession(
  paymentPayload: PaymentPayload,
  resourceUrl: string,
  resourcePath: string,
): boolean {
  const resource = paymentPayload.resource;
  if (!resource || typeof resource !== "object") {
    return false;
  }
  const url = (resource as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim()) {
    return false;
  }
  const trimmed = url.trim();
  if (trimmed === resourceUrl || trimmed === resourcePath) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname !== resourcePath) {
      return false;
    }
    // Absolute client URL → require same origin as server-authored resource.
    const authored = new URL(resourceUrl);
    return parsed.origin === authored.origin;
  } catch {
    return false;
  }
}

/**
 * Exact EVM authorizations bind amount+payTo, not resource URL. When the
 * HTTP product is settle-open at the same USD price, a buyer could reuse that
 * authorization on the session gate (AppSec #76). Fail closed until prices
 * (or payTo) diverge.
 */
export function sessionPriceCollidesWithProduct(
  sessionPrice: string,
  productPrice: string,
): boolean {
  try {
    return (
      usdMoneyToAtomicUsdc(sessionPrice) === usdMoneyToAtomicUsdc(productPrice)
    );
  } catch {
    return true;
  }
}

/**
 * Replay-time check that `accepted` still targets this route's network/scheme.
 * paydigest covers only authorization material, so resource/accepted must be
 * revalidated before reusing a stored grant (Copilot #76).
 */
export function paymentAcceptedMatchesRow(
  paymentPayload: PaymentPayload,
  row: PaidRouteRow,
): boolean {
  const accepted = paymentPayload.accepted;
  if (!accepted || typeof accepted !== "object") {
    return false;
  }
  const record = accepted as Record<string, unknown>;
  const scheme = record.scheme;
  if (typeof scheme === "string" && scheme.trim().toLowerCase() !== "exact") {
    return false;
  }
  const network = record.network;
  if (typeof network !== "string" || !network.trim()) {
    return false;
  }
  return network.trim().toLowerCase() === row.network.trim().toLowerCase();
}

/**
 * Build SessionPaymentProof from a successful CDP settle.
 * Requires a valid EVM tx → `tx:{hash}` settleRef (never invent settle_id).
 * Idempotency uses payment-payload digest so handler can replay without settle.
 */
export async function sessionProofFromSettle(input: {
  settle: SettleResponse;
  network: string;
  paymentPayload: PaymentPayload;
  verifyPayer?: string | null;
}): Promise<
  | SessionPaymentProof
  | { error: "invalid_tx" | "invalid_payer" | "invalid_network" }
> {
  const settledNetwork =
    input.settle.network === null || input.settle.network === undefined
      ? ""
      : String(input.settle.network).trim().toLowerCase();
  if (
    settledNetwork.length > 0 &&
    settledNetwork !== input.network.trim().toLowerCase()
  ) {
    return { error: "invalid_network" };
  }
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
  const idempotencyKey = await paymentPayloadIdempotencyKey(
    input.paymentPayload,
  );
  return {
    payer,
    settleRef,
    idempotencyKey,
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
      // Exact EVM cannot bind resource.url; refuse dual-arm at identical price.
      if (
        options.config.productEnabled &&
        sessionPriceCollidesWithProduct(row.price, options.config.productPrice)
      ) {
        return paymentUnavailable(requestId);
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

      const signatureHeader = extractPaymentSignature(request);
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

      if (
        !paymentResourceBoundToSession(
          paymentPayload,
          resourceUrl,
          resourcePath,
        )
      ) {
        return challenge402(row, requestId);
      }

      if (!paymentAcceptedMatchesRow(paymentPayload, row)) {
        return challenge402(row, requestId);
      }

      const matched = server.findMatchingRequirements(
        requirements,
        paymentPayload,
      );
      if (!matched) {
        return challenge402(row, requestId);
      }

      const digest = await paymentPayloadIdempotencyKey(paymentPayload);
      const cachedProof = settledProofByDigest.get(digest);
      if (cachedProof) {
        return cachedProof;
      }
      const inflight = inflightSettlesByDigest.get(digest);
      if (inflight) {
        return inflight;
      }

      const settleWork = (async (): Promise<Response | SessionPaymentProof> => {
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

        // After verify, do not return unpaid 402 — that prompts a new auth and
        // a second charge. Fail closed so the client retries the same payload
        // (handler can recover via paydigest grant replay when settle did land).
        if (!settle.success) {
          return paymentUnavailable(requestId);
        }

        const proof = await sessionProofFromSettle({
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
        rememberSettledProof(digest, proof);
        return proof;
      })();

      inflightSettlesByDigest.set(digest, settleWork);
      try {
        return await settleWork;
      } finally {
        if (inflightSettlesByDigest.get(digest) === settleWork) {
          inflightSettlesByDigest.delete(digest);
        }
      }
    },
  };
}
