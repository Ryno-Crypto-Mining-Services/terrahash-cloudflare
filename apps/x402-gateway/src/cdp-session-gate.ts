/**
 * CDP Path B payment gate for paid session routes (Gate 2 / paid MCP).
 *
 * Unpaid → 402 challenge (JSON body + PAYMENT-REQUIRED header).
 * Paid opening path (Gate 2 Q5): decode PAYMENT-SIGNATURE → **verify** →
 * registry hop → **settle** on 2xx → SessionPaymentProof `tx:{hash}` (TA-250).
 * Product Path B already verify→handler→settle; session now matches that
 * buyer-safe order. No homemade facilitator. Base mainnet is admitted only
 * when `resolveCdpConfig` already required `X402_MAINNET_OPT_IN`. Malformed
 * tx → fail closed (no invented id).
 */

import { createFacilitatorConfig } from "@coinbase/x402";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
} from "@x402/core/http";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type {
  PaymentPayload,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { logBazaarExtension } from "./bazaar-extension-log";
import { installCdpFacilitatorErrorLogging } from "./cdp-facilitator-error";
import { paymentPayloadForCdpFacilitator } from "./cdp-facilitator-payload";
import {
  paidMcpBareHttpServerDescription,
  paidMcpBtcInsightsBareHttpBazaarExtensions,
  paidMcpBtcInsightsBazaarExtensions,
  paidMcpChallengeResourceDescription,
  paidMcpToolNameFromCatalogUrl,
  paidMcpToolNameFromResourceUrl,
  paidMcpToolQuery,
  paidMcpToolResourceUrlForChallenge,
  paidRouteSessionDescription,
} from "./discovery";
import type { CdpRuntimeConfig } from "./env";
import { jsonResponse } from "./response";
import type { PaidRouteRow } from "./paid-routes";
import type {
  SessionPaymentGate,
  SessionPaymentProof,
  VerifiedSessionPayment,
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

installCdpFacilitatorErrorLogging();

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
 * Caller must pass a config already admitted by `resolveCdpConfig` (mainnet
 * only with `X402_MAINNET_OPT_IN`).
 */
export async function getOrCreateSessionCdpServer(
  config: CdpRuntimeConfig,
): Promise<x402ResourceServer> {
  const fingerprint = configFingerprint(config);
  if (sessionServerCache?.fingerprint === fingerprint) {
    await sessionServerCache.ready;
    return sessionServerCache.server;
  }

  // Wizard Express wiring adapted to Workers: HTTPFacilitatorClient +
  // x402ResourceServer + ExactEvmScheme + bazaarResourceServerExtension.
  // Facilitator base is Coinbase `.../platform/v2/x402` (official SDK default),
  // not x402.org and not the wizard's `.../x402/facilitator` client suffix.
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
  // Match @x402/hono auto-register so Bazaar declarations enrich consistently.
  if (!server.hasExtension("bazaar")) {
    server.registerExtension(bazaarResourceServerExtension);
  }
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
 * Settle outcome shared across concurrent waiters — never a Response (body /
 * X-Request-ID are per-request; Copilot #76).
 */
type SharedSettleOutcome =
  | { kind: "proof"; proof: SessionPaymentProof }
  | { kind: "unavailable" }
  | { kind: "challenge" };

/**
 * Isolate-local in-flight settles keyed by paydigest + canonical route.
 * Serializes concurrent identical opens so only one CDP settle runs.
 */
const inflightSettlesByKey = new Map<string, Promise<SharedSettleOutcome>>();

/**
 * Successful settle proofs keyed by paydigest + route (cap 256). Bridges the
 * settle→`store.put` window without cross-route reuse.
 */
const SETTLED_PROOF_CACHE_CAP = 256;
const settledProofByKey = new Map<string, SessionPaymentProof>();

export function settleCacheKey(input: {
  digest: string;
  kind: string;
  slug: string;
  price: string;
  network: string;
}): string {
  return [
    input.digest,
    input.kind.trim().toLowerCase(),
    input.slug.trim().toLowerCase(),
    input.price.trim(),
    input.network.trim().toLowerCase(),
  ].join("|");
}

function rememberSettledProof(key: string, proof: SessionPaymentProof): void {
  if (settledProofByKey.size >= SETTLED_PROOF_CACHE_CAP) {
    const oldest = settledProofByKey.keys().next().value;
    if (oldest !== undefined) {
      settledProofByKey.delete(oldest);
    }
  }
  settledProofByKey.set(key, proof);
}

/** Drop a settle-proof cache entry (e.g. after revoke). */
export function forgetSettledProof(key: string): void {
  settledProofByKey.delete(key);
}

function responseFromSharedOutcome(
  outcome: SharedSettleOutcome,
  row: PaidRouteRow,
  requestId: string,
): Response | SessionPaymentProof {
  switch (outcome.kind) {
    case "proof":
      return outcome.proof;
    case "unavailable":
      return paymentUnavailable(requestId);
    case "challenge":
      return challenge402(row, requestId);
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

/** Test-only: clear isolate memo (server + in-flight + settle-proof cache). */
export function resetSessionCdpServerCacheForTests(): void {
  sessionServerCache = null;
  inflightSettlesByKey.clear();
  settledProofByKey.clear();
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

type EchoedPaymentRequired = {
  resource?: unknown;
  extensions?: unknown;
  accepts?: unknown;
};

/**
 * Error string `@x402/mcp` `createPaymentWrapper` passes to
 * `createPaymentRequiredResponse` when a tools/call has no payment.
 * The HTTP header is that object. The MCP package then places the same
 * object in a tool result (`isError`, `structuredContent`, `content[0].text`),
 * which the streamable HTTP transport delivers as JSON-RPC. It does not
 * emit an HTTP 402 by itself.
 */
export const PAID_MCP_PAYMENT_REQUIRED_ERROR =
  "Payment required to access this tool";

type BazaarCatalogForm = "http" | "mcp";

/**
 * Bare https session URL: no query and no fragment. `?tool=`, a legacy
 * fragment, and `mcp://tool/` stay on the per-tool MCP catalog form.
 */
function paymentResourceIsBareHttpUrl(url: string): boolean {
  if (paidMcpToolNameFromResourceUrl(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.search === "" && parsed.hash === "";
  } catch {
    return false;
  }
}

function paymentResourceUrl(payload: PaymentPayload): string | null {
  const resource = payload.resource;
  if (!resource || typeof resource !== "object") {
    return null;
  }
  const url = (resource as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim()) {
    return null;
  }
  return url.trim();
}

/**
 * Catalog form the facilitator should see for this payment. A bare-URL
 * payment refreshes the HTTP entry. A per-tool payment keeps the MCP entry.
 */
function bazaarFormForPayment(payload: PaymentPayload): BazaarCatalogForm {
  const url = paymentResourceUrl(payload);
  if (url && paymentResourceIsBareHttpUrl(url)) {
    return "http";
  }
  return "mcp";
}

function declaredBazaarExtensions(
  row: PaidRouteRow,
  toolName: string | null | undefined,
  form: BazaarCatalogForm,
): Record<string, unknown> | undefined {
  if (!isBtcInsightsRow(row)) {
    return undefined;
  }
  switch (form) {
    case "http":
      return paidMcpBtcInsightsBareHttpBazaarExtensions();
    case "mcp":
      return paidMcpBtcInsightsBazaarExtensions(toolName);
    default: {
      const _exhaustive: never = form;
      return _exhaustive;
    }
  }
}

function toolNameFromPaymentPayload(payload: PaymentPayload): string | null {
  const resource = payload.resource;
  if (!resource || typeof resource !== "object") {
    return null;
  }
  const url = (resource as { url?: unknown }).url;
  if (typeof url !== "string") {
    return null;
  }
  return paidMcpToolNameFromCatalogUrl(url);
}

/**
 * Tool name for the settle bazaar hook. Prefer the name verify already
 * accepted. A bare session URL names no tool, and re-reading it would fall
 * back to the example tool.
 */
function settleBazaarToolName(
  verified: VerifiedSessionPayment,
  paymentPayload: PaymentPayload,
): string | null {
  if (typeof verified.toolName === "string" && verified.toolName.length > 0) {
    return verified.toolName;
  }
  return toolNameFromPaymentPayload(paymentPayload);
}

function isBtcInsightsRow(row: PaidRouteRow): boolean {
  return row.kind === "mcp" && row.slug === "btc-insights";
}

function challenge402(
  row: PaidRouteRow,
  requestId: string,
  paymentRequired?: EchoedPaymentRequired,
): Response {
  const headers: HeadersInit = {};
  if (paymentRequired) {
    // PAYMENT-REQUIRED is the challenge signal. This function always
    // answers HTTP 402. withMcpPaymentToolResult may copy this header
    // onto HTTP 200 for an opted-in unpaid tools/call. A request that
    // carries a payment header is never moved off 402.
    headers["PAYMENT-REQUIRED"] = encodePaymentRequiredHeader(
      paymentRequired as Parameters<typeof encodePaymentRequiredHeader>[0],
    );
  }
  // Per-tool MCP challenges copy the header resource and bazaar block.
  // Other routes keep the path-only accepts.resource string.
  const echoedResource = paymentRequired?.resource;
  const perTool =
    isBtcInsightsRow(row) &&
    echoedResource !== null &&
    typeof echoedResource === "object";
  const echoedUrl =
    perTool && typeof (echoedResource as { url?: unknown }).url === "string"
      ? (echoedResource as { url: string }).url
      : null;
  const headerAccepts = Array.isArray(paymentRequired?.accepts)
    ? paymentRequired.accepts
    : null;
  const body: Record<string, unknown> = {
    error: "payment_required",
    accepts:
      perTool && headerAccepts
        ? headerAccepts
        : {
            scheme: "exact",
            network: row.network,
            price: row.price,
            resource: echoedUrl ?? paidSessionResourcePath(row),
            description: paidRouteSessionDescription(row),
          },
    session: {
      window_seconds: row.sessionWindowSeconds,
      call_cap: row.sessionCallCap,
      rate_limit: row.sessionRateLimit,
    },
  };
  if (perTool && paymentRequired) {
    body.resource = echoedResource;
    if (paymentRequired.extensions !== undefined) {
      body.extensions = paymentRequired.extensions;
    }
  }
  return jsonResponse(body, 402, requestId, headers);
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
 * True when the client attached a payment attempt.
 * HTTP 200 challenge opt-in must not apply: the response stays 402.
 * `PAYMENT-REQUIRED` is the challenge we send. `PAYMENT-RESPONSE` is a
 * settle receipt. Neither one is a client payment attempt.
 */
export function requestCarriesPaymentHeader(request: Request): boolean {
  if (extractPaymentSignature(request)) {
    return true;
  }
  const legacy = request.headers.get("X-PAYMENT")?.trim() ?? "";
  if (legacy.length > 0) {
    return true;
  }
  const mock = request.headers.get("X-Mock-Payment")?.trim() ?? "";
  return mock.length > 0;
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
 * Requires an absolute URL matching path **and** origin (path-only rejected —
 * Security Reviewer #76: path rewrite enabled Exact SKU confusion).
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
  if (trimmed === resourceUrl) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    // Query and fragment are per-tool catalog URLs, not the any-tool
    // session URL. Buyers echo resource.url from the 402, so a `?tool=`
    // payment must not authorize a different tools/call.
    if (parsed.hash !== "" || parsed.search !== "") {
      return false;
    }
    if (parsed.pathname !== resourcePath) {
      return false;
    }
    const authored = new URL(resourceUrl);
    return parsed.origin === authored.origin;
  } catch {
    // Relative / path-only resource.url is not bindable under Exact EVM.
    return false;
  }
}

/**
 * Accept the per-tool https URL when it names the tool in this tools/call
 * and that tool is allowlisted. Current challenges use `?tool=<name>`.
 * In-flight payments that still echo `#<name>` are accepted on the same
 * condition. The tool is read from the payment payload, not from a
 * fragment the HTTP client would have dropped.
 */
export function paymentResourceIsSessionToolUrl(
  paymentPayload: PaymentPayload,
  resourceUrl: string,
  resourcePath: string,
  allowedTools: readonly string[],
  toolName: string | null | undefined,
): boolean {
  const resource = paymentPayload.resource;
  if (!resource || typeof resource !== "object") {
    return false;
  }
  const url = (resource as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim() || !toolName) {
    return false;
  }
  let parsed: URL;
  let authored: URL;
  try {
    parsed = new URL(url.trim());
    authored = new URL(resourceUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.origin !== authored.origin || parsed.pathname !== resourcePath) {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (parsed.search !== "" && parsed.hash !== "") {
    return false;
  }
  const name = paidMcpToolNameFromCatalogUrl(url.trim());
  if (!name || name !== toolName || !allowedTools.includes(name)) {
    return false;
  }
  return true;
}

/**
 * Opening-payment resource check. The bare HTTP session URL (no query, no
 * fragment) authorizes any allowlisted tool. The advertised `?tool=<name>`
 * URL, a legacy `#<name>` URL, and legacy `mcp://tool/` authorize only the
 * tool named in this tools/call.
 */
export function paymentResourceAuthorizesOpening(input: {
  paymentPayload: PaymentPayload;
  resourceUrl: string;
  resourcePath: string;
  toolName?: string | null;
  allowedTools?: readonly string[] | null;
  perToolResource: boolean;
}): boolean {
  if (
    paymentResourceBoundToSession(
      input.paymentPayload,
      input.resourceUrl,
      input.resourcePath,
    )
  ) {
    return true;
  }
  if (!input.perToolResource) {
    return false;
  }
  const allowed = input.allowedTools ?? [];
  return (
    paymentResourceIsSessionToolUrl(
      input.paymentPayload,
      input.resourceUrl,
      input.resourcePath,
      allowed,
      input.toolName,
    ) ||
    paymentResourceIsAllowlistedMcpTool(
      input.paymentPayload,
      allowed,
      input.toolName,
    )
  );
}

/**
 * Accept `mcp://tool/<name>` only when `<name>` is allowlisted and is the
 * tool in this tools/call. A challenge for one tool cannot pay a different
 * allowlisted tool. The HTTP session URL stays valid for any tool via
 * {@link paymentResourceBoundToSession}.
 */
export function paymentResourceIsAllowlistedMcpTool(
  paymentPayload: PaymentPayload,
  allowedTools: readonly string[],
  toolName: string | null | undefined,
): boolean {
  const resource = paymentPayload.resource;
  if (!resource || typeof resource !== "object") {
    return false;
  }
  const url = (resource as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim()) {
    return false;
  }
  const name = paidMcpToolNameFromResourceUrl(url);
  if (!name || !toolName || name !== toolName) {
    return false;
  }
  return allowedTools.includes(name);
}

/**
 * Exact EVM authorizations bind amount+payTo, not resource URL. Identical USD
 * prices across settle-registered SKUs (ping / product / session) allow
 * authorization reuse after rewriting unsigned `resource.url` (Security
 * Reviewer #76). Fail closed when atomic amounts match.
 */
export function exactUsdPricesCollide(
  leftPrice: string,
  rightPrice: string,
): boolean {
  try {
    return usdMoneyToAtomicUsdc(leftPrice) === usdMoneyToAtomicUsdc(rightPrice);
  } catch {
    return true;
  }
}

/** @deprecated Prefer {@link exactUsdPricesCollide}. */
export function sessionPriceCollidesWithProduct(
  sessionPrice: string,
  productPrice: string,
): boolean {
  return exactUsdPricesCollide(sessionPrice, productPrice);
}

/**
 * Session settle must not share Exact amount with diagnostic ping (always
 * settle-registered on Path B) or with product when product settle is open.
 */
export function sessionExactCollidesWithOpenSkus(
  sessionPrice: string,
  config: Pick<CdpRuntimeConfig, "price" | "productPrice" | "productEnabled">,
): boolean {
  if (exactUsdPricesCollide(sessionPrice, config.price)) {
    return true;
  }
  if (
    config.productEnabled &&
    exactUsdPricesCollide(sessionPrice, config.productPrice)
  ) {
    return true;
  }
  return false;
}

/**
 * Replay-time check that `accepted` matches this route's Exact terms.
 * paydigest covers only authorization material, so resource/accepted must be
 * revalidated before reusing a stored grant (Copilot #76).
 */
export function paymentAcceptedMatchesRow(
  paymentPayload: PaymentPayload,
  row: PaidRouteRow,
  options?: { payTo?: string },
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
  if (network.trim().toLowerCase() !== row.network.trim().toLowerCase()) {
    return false;
  }
  const amount = record.amount;
  if (typeof amount === "string" && amount.trim()) {
    try {
      if (amount.trim() !== usdMoneyToAtomicUsdc(row.price)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const payTo = options?.payTo?.trim();
  const acceptedPayTo = record.payTo;
  if (
    payTo &&
    typeof acceptedPayTo === "string" &&
    acceptedPayTo.trim() &&
    acceptedPayTo.trim().toLowerCase() !== payTo.toLowerCase()
  ) {
    return false;
  }
  return true;
}

/**
 * Require agreement among present payer sources (settle / verify / auth).
 * Mismatch → null (fail closed). Absent fields are skipped.
 */
export function agreePayerCaip10(
  network: string,
  sources: ReadonlyArray<string | null | undefined>,
): string | null {
  let agreed: string | null = null;
  for (const raw of sources) {
    const next = normalizePayerCaip10(network, raw);
    if (!next) {
      continue;
    }
    if (!agreed) {
      agreed = next;
      continue;
    }
    if (agreed !== next) {
      return null;
    }
  }
  return agreed;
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
  const payer = agreePayerCaip10(input.network, [
    input.settle.payer,
    input.verifyPayer,
    payerFromPaymentPayload(input.network, input.paymentPayload),
  ]);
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
 * CDP Path B SessionPaymentGate: challenge unpaid; verify then settle after
 * registry 2xx. Network must match the resolved CDP config (mainnet only when
 * that config was admitted with `X402_MAINNET_OPT_IN`). Does not free-forward.
 */
export function createCdpSessionPaymentGate(
  options: CdpSessionPaymentGateOptions,
): SessionPaymentGate {
  const getServer = options.getServer ?? getOrCreateSessionCdpServer;

  async function prepareServer(
    request: Request,
    row: PaidRouteRow,
    requestId: string,
  ): Promise<
    | Response
    | {
        server: x402ResourceServer;
        resourceUrl: string;
        resourcePath: string;
        requirements: Awaited<
          ReturnType<x402ResourceServer["buildPaymentRequirements"]>
        >;
      }
  > {
    if (row.network !== options.config.network) {
      return paymentUnavailable(requestId);
    }
    if (sessionExactCollidesWithOpenSkus(row.price, options.config)) {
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
    return { server, resourceUrl, resourcePath, requirements };
  }

  async function verifyOpeningPayment({
    request,
    row,
    requestId,
    toolName,
  }: {
    request: Request;
    row: PaidRouteRow;
    requestId: string;
    toolName?: string | null;
  }): Promise<Response | VerifiedSessionPayment> {
    const prepared = await prepareServer(request, row, requestId);
    if (prepared instanceof Response) {
      return prepared;
    }
    const { server, resourceUrl, resourcePath, requirements } = prepared;

    const signatureHeader = extractPaymentSignature(request);
    if (!signatureHeader) {
      const isBtcInsights = row.kind === "mcp" && row.slug === "btc-insights";
      // No `?tool=` (including `?challenge=mcp` alone) is the bare HTTP
      // catalog entry. `?tool=` keeps the per-tool MCP entry. toolName on
      // a bare POST is the tools/call being bought, not the catalog key.
      const bareHttpCatalog =
        isBtcInsights && !paidMcpToolQuery(request.url).present;
      const bazaarExtensions = !isBtcInsights
        ? undefined
        : bareHttpCatalog
          ? paidMcpBtcInsightsBareHttpBazaarExtensions()
          : paidMcpBtcInsightsBazaarExtensions(toolName);
      const challengeResourceUrl =
        isBtcInsights && !bareHttpCatalog
          ? paidMcpToolResourceUrlForChallenge(resourceUrl, toolName)
          : resourceUrl;
      const paymentRequired = await server.createPaymentRequiredResponse(
        requirements,
        {
          url: challengeResourceUrl,
          description: isBtcInsights
            ? bareHttpCatalog
              ? paidMcpBareHttpServerDescription()
              : paidMcpChallengeResourceDescription(toolName)
            : paidRouteSessionDescription(row),
          mimeType: "application/json",
        },
        isBtcInsights ? PAID_MCP_PAYMENT_REQUIRED_ERROR : "Payment required",
        bazaarExtensions,
      );
      return challenge402(row, requestId, paymentRequired);
    }

    let paymentPayload: PaymentPayload;
    try {
      paymentPayload = decodePaymentSignatureHeader(signatureHeader);
    } catch {
      return challenge402(row, requestId);
    }

    if (
      !paymentResourceAuthorizesOpening({
        paymentPayload,
        resourceUrl,
        resourcePath,
        toolName,
        allowedTools: row.allowedTools,
        perToolResource: row.kind === "mcp" && row.slug === "btc-insights",
      })
    ) {
      return challenge402(row, requestId);
    }

    if (
      !paymentAcceptedMatchesRow(paymentPayload, row, {
        payTo: options.config.payToAddress,
      })
    ) {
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
    const cacheKey = settleCacheKey({
      digest,
      kind: row.kind,
      slug: row.slug,
      price: row.price,
      network: row.network,
    });
    const cachedProof = settledProofByKey.get(cacheKey);
    if (cachedProof) {
      // Already settled in this isolate — surface as verified+settled via
      // settleVerifiedPayment short-circuit on cache.
      return {
        payer: cachedProof.payer,
        verifyPayer: cachedProof.payer,
        idempotencyKey: cachedProof.idempotencyKey,
        paymentPayload,
        matched,
        cacheKey,
        toolName: toolName ?? null,
      };
    }

    const transportContext = {
      request: {
        path: resourcePath,
        method: "POST",
      },
    };

    let verifyResult: VerifyResponse;
    try {
      verifyResult = await server.verifyPayment(
        paymentPayloadForCdpFacilitator(paymentPayload),
        matched,
        declaredBazaarExtensions(
          row,
          toolName,
          bazaarFormForPayment(paymentPayload),
        ),
        transportContext,
      );
    } catch {
      return paymentUnavailable(requestId);
    }
    logBazaarExtension({
      phase: "verify",
      requestId,
      carrier: verifyResult,
      logWhenAbsent: false,
    });
    if (!verifyResult.isValid) {
      return challenge402(row, requestId);
    }

    const payer =
      normalizePayerCaip10(row.network, verifyResult.payer) ??
      payerFromPaymentPayload(row.network, paymentPayload);
    if (!payer) {
      return paymentUnavailable(requestId);
    }

    return {
      payer,
      verifyPayer: verifyResult.payer ?? null,
      idempotencyKey: digest,
      paymentPayload,
      matched,
      cacheKey,
      toolName: toolName ?? null,
    };
  }

  async function settleVerifiedPayment({
    verified,
    row,
    requestId,
  }: {
    verified: VerifiedSessionPayment;
    row: PaidRouteRow;
    requestId: string;
  }): Promise<Response | SessionPaymentProof> {
    const cachedProof = settledProofByKey.get(verified.cacheKey);
    if (cachedProof) {
      return cachedProof;
    }
    const inflight = inflightSettlesByKey.get(verified.cacheKey);
    if (inflight) {
      return responseFromSharedOutcome(await inflight, row, requestId);
    }

    let server: x402ResourceServer;
    try {
      server = await getServer(options.config);
    } catch {
      return paymentUnavailable(requestId);
    }

    const paymentPayload = verified.paymentPayload as PaymentPayload;
    const matched = verified.matched as Parameters<
      x402ResourceServer["settlePayment"]
    >[1];
    const resourcePath = paidSessionResourcePath(row);

    const settleWork = (async (): Promise<SharedSettleOutcome> => {
      const transportContext = {
        request: {
          path: resourcePath,
          method: "POST",
        },
      };
      let settle: SettleResponse;
      try {
        settle = await server.settlePayment(
          paymentPayloadForCdpFacilitator(paymentPayload),
          matched,
          declaredBazaarExtensions(
            row,
            settleBazaarToolName(verified, paymentPayload),
            bazaarFormForPayment(paymentPayload),
          ),
          transportContext,
        );
      } catch {
        return { kind: "unavailable" };
      }
      // Sidechannel only. Spec §7.2.1 forbids forwarding EXTENSION-RESPONSES
      // to the buyer; PAYMENT-RESPONSE is built from the tx hash alone.
      logBazaarExtension({
        phase: "settle",
        requestId,
        carrier: settle,
        logWhenAbsent: true,
      });
      // After verify, do not return unpaid 402 — that prompts a new auth and
      // a second charge. Fail closed so the client retries the same payload.
      if (!settle.success) {
        return { kind: "unavailable" };
      }
      const proof = await sessionProofFromSettle({
        settle,
        network: row.network,
        paymentPayload,
        verifyPayer: verified.verifyPayer,
      });
      if ("error" in proof) {
        return { kind: "unavailable" };
      }
      rememberSettledProof(verified.cacheKey, proof);
      return { kind: "proof", proof };
    })();

    inflightSettlesByKey.set(verified.cacheKey, settleWork);
    try {
      return responseFromSharedOutcome(await settleWork, row, requestId);
    } finally {
      if (inflightSettlesByKey.get(verified.cacheKey) === settleWork) {
        inflightSettlesByKey.delete(verified.cacheKey);
      }
    }
  }

  return {
    verifyOpeningPayment,
    settleVerifiedPayment,
    async requirePayment(input) {
      const verified = await verifyOpeningPayment(input);
      if (verified instanceof Response) {
        return verified;
      }
      return settleVerifiedPayment({
        verified,
        row: input.row,
        requestId: input.requestId,
      });
    },
  };
}
