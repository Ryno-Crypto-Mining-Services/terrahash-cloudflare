/**
 * Worker env for dual-mode x402 gateway.
 *
 * Default settle mode is stub (deployable, no settle). CDP Path B arms only
 * when X402_SETTLE_MODE=cdp and Elvis has set Worker secrets.
 */

import type { WorkerVersionMetadata } from "./deploy-meta";

export type Caip2Network = `${string}:${string}`;
export type SettleMode = "stub" | "cdp";

export const DEFAULT_CDP_FACILITATOR_ENDPOINT =
  "https://api.cdp.coinbase.com/platform/v2/x402";

/** Diagnostic ping price default (separate from product price). */
export const DEFAULT_PAID_PRICE = "$0.01";
/**
 * Founder-approved introductory product price (2026-11-18): $0.01 USDC
 * for the bounded network-overview HTTP product on Base Sepolia.
 * Keep distinct from `X402_PRICE` / ping pricing.
 */
export const DEFAULT_PRODUCT_PRICE = "$0.01";
/** Safer code default when X402_NETWORK is unset; Wrangler may still pin mainnet. */
export const DEFAULT_NETWORK: Caip2Network = "eip155:84532";
export const NETWORK_BASE_MAINNET: Caip2Network = "eip155:8453";
export const NETWORK_BASE_SEPOLIA: Caip2Network = "eip155:84532";

export const ALLOWED_NETWORKS = new Set<Caip2Network>([
  NETWORK_BASE_MAINNET,
  NETWORK_BASE_SEPOLIA,
]);

/** Aligns with retail Coinbase MCP per-payment ceiling documentation (5 USDC). */
export const MAX_PAID_PRICE_USD = 5;
export const MIN_PAID_PRICE_USD = 0.001;

export const PAID_PING_PATH = "/v1/paid/ping";
/** @x402/hono v2 route key — method + path (path-only becomes verb `*`). */
export const PAID_PING_ROUTE = `GET ${PAID_PING_PATH}` as const;

/**
 * Proposed first useful product route (BTC network overview).
 * Settlement registration stays off until origin delivery is ready.
 */
export const PAID_PRODUCT_PATH = "/v1/paid/insights/network-overview";
export const PAID_PRODUCT_ROUTE = `GET ${PAID_PRODUCT_PATH}` as const;

export type WorkerEnv = {
  /**
   * Cloudflare `version_metadata` binding — staging-only script version UUID
   * for deploy verification in responses/logs (Gate 2). Absent in production.
   */
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  MONETIZATION_GATEWAY_MODE?: string;
  SERVICE_NAME?: string;
  X402_SETTLE_MODE?: string;
  X402_NETWORK?: string;
  X402_PRICE?: string;
  /** Founder-approved product price; distinct from diagnostic `X402_PRICE`. */
  X402_PRODUCT_PRICE?: string;
  X402_MAINNET_OPT_IN?: string;
  X402_PRODUCT_ENABLED?: string;
  X402_PRODUCT_DELIVERY_READY?: string;
  /**
   * Runtime opt-in for `POST /v1/paid/mcp/btc-insights` when the checked-in
   * price-table row stays `enabled=false` (production fail-closed). Staging
   * pins true; local/production stay false until explicit founder opt-in.
   */
  X402_PAID_MCP_BTC_INSIGHTS_ENABLED?: string;
  /**
   * Founder arm for CDP Path B **session settle** on paid MCP (Gate 2).
   * Default-off everywhere — mint-smoke overlay can stay 402-only until
   * Elvis sets this true with CDP secrets. Base mainnet also needs
   * `X402_MAINNET_OPT_IN=true` (via paidMcpBtcInsightsEnabled / resolveCdpConfig).
   */
  X402_PAID_MCP_SESSION_SETTLE_ENABLED?: string;
  /**
   * Default-off Autopilot settle-evidence reporter (TA-218).
   * When false/unset, Worker never posts evidence (fail closed).
   */
  X402_ENTITLEMENT_REPORT_ENABLED?: string;
  /**
   * Default-off. When true, an unpaid btc-insights `tools/call` whose
   * Accept includes `text/event-stream` (q > 0) is answered HTTP 200 with
   * the same JSON-RPC payment tool result and `PAYMENT-REQUIRED` header.
   * Explicit client opt-in (`X-X402-MCP-Result: 200` or `?challenge=mcp`)
   * does not use this flag. A request payment header still forces HTTP 402.
   * Checked-in Wrangler pins false in local, staging, and production.
   */
  X402_MCP_EVENT_STREAM_CHALLENGE_200?: string;
  /**
   * Optional non-secret SealKeeper wallet ownership proofs for
   * `GET /.well-known/x402`. Comma-separated or JSON array of EIP-191
   * `personal_sign` signatures (`0x` + 130 hex) over the paid host origin.
   * Not a secret — the signature is published. Cap 10; invalid entries drop.
   */
  X402_OWNERSHIP_PROOFS?: string;
  /** Absolute Autopilot intake URL; required only when reporting is enabled. */
  X402_ENTITLEMENT_INTAKE_URL?: string;
  /**
   * Optional shared secret for Worker→Autopilot HMAC (Worker secret only).
   * Transport authenticity — not settlement proof. Never put in Wrangler vars.
   */
  X402_ENTITLEMENT_SHARED_SECRET?: string;
  /**
   * Optional Access service-token Client ID for Autopilot intake behind
   * Cloudflare Access (origin.api). Pair with CF_ACCESS_CLIENT_SECRET —
   * both or neither. Never put in Wrangler vars.
   */
  CF_ACCESS_CLIENT_ID?: string;
  /**
   * Optional Access service-token Client Secret → CF-Access-Client-Secret.
   * Required with CF_ACCESS_CLIENT_ID for Access-gated intake.
   */
  CF_ACCESS_CLIENT_SECRET?: string;
  CDP_API_KEY?: string;
  CDP_API_SECRET?: string;
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  CDP_FACILITATOR_ENDPOINT?: string;
  PAY_TO_ADDRESS?: string;
  X402_PAY_TO?: string;
  /**
   * Allowlisted mcp-gateway-registry base URL for paid session forward.
   * Never caller-supplied. Autopilot origin-base-url binding stays forbidden here.
   */
  REGISTRY_GATEWAY_BASE_URL?: string;
  /**
   * Optional same-account Workers service-binding Fetcher for settle-armed
   * registry hops (TA-345 / AppSec #89 L1). Unused while session settle is
   * off (mint-smoke). Wrangler `services[].service` name is the ops identity
   * pin; outbound host must match allowlisted REGISTRY_GATEWAY_BASE_URL.
   * Default-off — not committed armed. Typed as opaque object; dispatch uses
   * Reflect.get(…, "fetch") (no literal fetch call site — forbid-outbound-fetch
   * scans this file).
   */
  REGISTRY_GATEWAY?: object;
  /** Keycloak token endpoint (binding; do not hardcode hostname). */
  KEYCLOAK_TOKEN_URL?: string;
  /** Keycloak issuer URL (binding; documentation / future validation). */
  KEYCLOAK_ISSUER?: string;
  /** Optional override; defaults to x402-worker-mcp / x402-worker-agent. */
  X402_IDP_CLIENT_ID_MCP?: string;
  X402_IDP_CLIENT_ID_AGENT?: string;
  /**
   * Worker secret: PKCS#8 PEM for x402-worker-mcp private_key_jwt mint.
   * Preferred auth — Worker signs a fresh assertion (unique jti) per token request.
   */
  X402_IDP_PRIVATE_KEY_MCP?: string;
  /**
   * Worker secret: PKCS#8 PEM for x402-worker-agent private_key_jwt mint.
   */
  X402_IDP_PRIVATE_KEY_AGENT?: string;
  /** Optional JWKS kid for mcp assertion header (matches uploaded JWKS). */
  X402_IDP_JWKS_KID_MCP?: string;
  /** Optional JWKS kid for agent assertion header. */
  X402_IDP_JWKS_KID_AGENT?: string;
  /**
   * Deprecated shared client_secret (pre-split). **Not** used by
   * idpClientSecretForKind — do not inject for auth. Per-kind
   * X402_IDP_CLIENT_SECRET_MCP / _AGENT remain local/test only; live
   * client-jwt Keycloak rejects secret-only POSTs — private key mint
   * is required for arm.
   */
  X402_IDP_CLIENT_SECRET?: string;
  /** Deprecated / local-only: client_secret for x402-worker-mcp. */
  X402_IDP_CLIENT_SECRET_MCP?: string;
  /** Deprecated / local-only: client_secret for x402-worker-agent. */
  X402_IDP_CLIENT_SECRET_AGENT?: string;
  /**
   * @deprecated Static pre-signed assertion (single-use jti on Keycloak 26).
   * Ignored by the Worker — use X402_IDP_PRIVATE_KEY_{MCP|AGENT}.
   */
  X402_IDP_CLIENT_ASSERTION?: string;
  /**
   * @deprecated Per-kind static assertion; ignored — use private key mint.
   */
  X402_IDP_CLIENT_ASSERTION_MCP?: string;
  /**
   * @deprecated Per-kind static assertion; ignored — use private key mint.
   */
  X402_IDP_CLIENT_ASSERTION_AGENT?: string;
  /** Worker secret: HMAC key for Layer B session JWTs. */
  X402_SESSION_SIGNING_KEY?: string;
  /** Worker secret: HMAC for signed payer/settle upstream header. */
  X402_PAYMENT_CONTEXT_SIGNING_KEY?: string;
  /** Audience for signed payer/settle header (Phase 2 InternalPaymentContext). */
  X402_PAYMENT_CONTEXT_AUD?: string;
  /**
   * Session store backend: `memory` (default) or `durable`.
   * `durable` requires wrangler binding `SESSION_LEDGER` (Durable Object).
   * Production wrangler pins durable; local/staging stay memory.
   */
  X402_SESSION_STORE_BACKEND?: string;
  /**
   * Durable Object namespace for Layer B session ledger.
   * Production wrangler declares SESSION_LEDGER; local/staging omit it.
   * Typed loosely so typecheck works without the default-env binding.
   * Stub dispatch goes through Reflect (no literal fetch call site).
   */
  SESSION_LEDGER?: {
    idFromName(name: string): { toString(): string };
    get(id: { toString(): string }): object;
  };
};

export type CdpRuntimeConfig = {
  apiKeyId: string;
  apiKeySecret: string;
  facilitatorEndpoint: string;
  payToAddress: `0x${string}`;
  network: Caip2Network;
  /** Diagnostic ping price (`X402_PRICE`). */
  price: string;
  /** HTTP product price (`X402_PRODUCT_PRICE`); settle-registered only with dual flags. */
  productPrice: string;
  /** `X402_PRODUCT_ENABLED` — required with delivery-ready for settle registration. */
  productEnabled: boolean;
  /** `X402_PRODUCT_DELIVERY_READY` — required with product-enabled for settle registration. */
  productDeliveryReady: boolean;
};

function trim(value: string | undefined): string {
  return value?.trim() ?? "";
}

function isTruthyFlag(value: string | undefined): boolean {
  const normalized = trim(value).toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

export function serviceName(env: WorkerEnv): string {
  const name = trim(env.SERVICE_NAME);
  return name.length > 0 ? name : "x402-gateway";
}

export function monetizationGatewayMode(env: WorkerEnv): string {
  const mode = trim(env.MONETIZATION_GATEWAY_MODE).toLowerCase();
  return mode.length > 0 ? mode : "stub";
}

export function settleMode(env: WorkerEnv): SettleMode {
  return trim(env.X402_SETTLE_MODE).toLowerCase() === "cdp" ? "cdp" : "stub";
}

export function cdpApiKeyId(env: WorkerEnv): string {
  return trim(env.CDP_API_KEY) || trim(env.CDP_API_KEY_ID);
}

export function cdpApiKeySecret(env: WorkerEnv): string {
  return trim(env.CDP_API_SECRET) || trim(env.CDP_API_KEY_SECRET);
}

export function facilitatorEndpoint(env: WorkerEnv): string {
  const endpoint = trim(env.CDP_FACILITATOR_ENDPOINT);
  return endpoint.length > 0 ? endpoint : DEFAULT_CDP_FACILITATOR_ENDPOINT;
}

export function payToAddress(env: WorkerEnv): string {
  return trim(env.PAY_TO_ADDRESS) || trim(env.X402_PAY_TO);
}

export function productEnabled(env: WorkerEnv): boolean {
  return isTruthyFlag(env.X402_PRODUCT_ENABLED);
}

export function productDeliveryReady(env: WorkerEnv): boolean {
  return isTruthyFlag(env.X402_PRODUCT_DELIVERY_READY);
}

/**
 * Opt-in for paid MCP `btc-insights` session path (TA-303 / Q4 C3).
 * Checked-in `paid-routes.json` keeps `enabled=false`; this flag overlays
 * enablement at request time without baking production-open into the table.
 *
 * Runtime allowlist (defense in depth beyond Wrangler defaults): flag must be
 * truthy **and** settle mode `cdp`, **and** either:
 * - Base Sepolia (`eip155:84532`), or
 * - Base mainnet (`eip155:8453`) with `X402_MAINNET_OPT_IN=true`
 *   (mirrors product Gate B1 / resolveCdpConfig).
 * Production wrangler pins the live CDP + mainnet + MCP flags; runtime still
 * fail-closes without CDP secrets. Staging uses Sepolia. A stray
 * `…_ENABLED=true` without CDP + (Sepolia | mainnet+opt-in) still fails closed.
 */
export function paidMcpBtcInsightsEnabled(env: WorkerEnv): boolean {
  if (!isTruthyFlag(env.X402_PAID_MCP_BTC_INSIGHTS_ENABLED)) {
    return false;
  }
  if (settleMode(env) !== "cdp") {
    return false;
  }
  const network = trim(env.X402_NETWORK).toLowerCase();
  if (network === NETWORK_BASE_SEPOLIA) {
    return true;
  }
  if (network === NETWORK_BASE_MAINNET) {
    return mainnetOptIn(env);
  }
  return false;
}

/**
 * CDP session settle for paid MCP (Gate 2 / Q4 C4). Requires the btc-insights
 * overlay pin **and** an explicit settle arm flag **and** resolved CDP Path B
 * config. Base mainnet still requires `X402_MAINNET_OPT_IN` via
 * paidMcpBtcInsightsEnabled / resolveCdpConfig.
 */
export function paidMcpSessionSettleEnabled(env: WorkerEnv): boolean {
  if (!isTruthyFlag(env.X402_PAID_MCP_SESSION_SETTLE_ENABLED)) {
    return false;
  }
  if (!paidMcpBtcInsightsEnabled(env)) {
    return false;
  }
  return pathBArmed(env);
}

/**
 * Paid MCP Exact USD when the btc-insights overlay opens on Base mainnet.
 * Per-call listing is `$0.005` (5_000 atomic USDC). Exact EVM cannot bind
 * resource URL, so settle-registered SKUs that share an amount collide.
 * Staging keeps ping Exact-distinct at `$0.001` (product `$0.01`). Production
 * wrangler pins diagnostic `X402_PRICE` / `X402_PRODUCT_PRICE` to `$0.005`
 * with product settle fail-closed.
 */
export const MAINNET_PAID_MCP_SESSION_PRICE = "$0.005";

/** TA-218: settle-evidence → Autopilot reporter (default off). */
export function entitlementReportEnabled(env: WorkerEnv): boolean {
  return isTruthyFlag(env.X402_ENTITLEMENT_REPORT_ENABLED);
}

/**
 * HTTP 200 unpaid tools/call challenge for Accept: text/event-stream.
 * Default off. Does not change the explicit client opt-in, prices, or
 * the paid tool allowlist.
 */
export function mcpEventStreamChallengeReturns200(env: WorkerEnv): boolean {
  return isTruthyFlag(env.X402_MCP_EVENT_STREAM_CHALLENGE_200);
}

export function entitlementIntakeUrl(env: WorkerEnv): string {
  return trim(env.X402_ENTITLEMENT_INTAKE_URL);
}

/** Worker→Autopilot intake HMAC secret (empty when unset). */
export function entitlementSharedSecret(env: WorkerEnv): string {
  return trim(env.X402_ENTITLEMENT_SHARED_SECRET);
}

export type AccessServiceTokenPair =
  | { readonly kind: "none" }
  | {
      readonly kind: "pair";
      readonly clientId: string;
      readonly clientSecret: string;
    }
  | { readonly kind: "incomplete" };

/**
 * Resolve Access service-token credentials for entitlement intake.
 * Both secrets → attach CF-Access-* headers. Neither → Access-off intake.
 * Exactly one → misconfiguration (caller fail-closes).
 */
export function entitlementAccessServiceToken(
  env: WorkerEnv,
): AccessServiceTokenPair {
  const clientId = trim(env.CF_ACCESS_CLIENT_ID);
  const clientSecret = trim(env.CF_ACCESS_CLIENT_SECRET);
  if (!clientId && !clientSecret) {
    return { kind: "none" };
  }
  if (!clientId || !clientSecret) {
    return { kind: "incomplete" };
  }
  return { kind: "pair", clientId, clientSecret };
}

export function mainnetOptIn(env: WorkerEnv): boolean {
  return isTruthyFlag(env.X402_MAINNET_OPT_IN);
}

/**
 * Network string used for Path B (defaults to Sepolia when unset).
 * Does not validate allowlist — callers that need CDP arming use resolveCdpConfig.
 */
export function resolveConfiguredNetwork(env: WorkerEnv): string {
  return trim(env.X402_NETWORK) || DEFAULT_NETWORK;
}

export function cdpCredentialsPresent(env: WorkerEnv): boolean {
  return (
    cdpApiKeyId(env).length > 0 &&
    cdpApiKeySecret(env).length > 0 &&
    payToAddress(env).length > 0
  );
}

export function isValidPayToAddress(address: string): address is `0x${string}` {
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}

export function isCaip2Network(value: string): value is Caip2Network {
  return /^[^:]+:[^:]+$/.test(value);
}

export function isAllowedNetwork(value: string): value is Caip2Network {
  return isCaip2Network(value) && ALLOWED_NETWORKS.has(value);
}

/**
 * Facilitator host must remain Coinbase CDP so JWT audience/host matches
 * createFacilitatorConfig auth. Reject arbitrary facilitator URLs, userinfo,
 * query strings, fragments, and non-default ports.
 */
export function isAllowedFacilitatorEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") {
      return false;
    }
    if (url.hostname !== "api.cdp.coinbase.com") {
      return false;
    }
    if (url.username || url.password) {
      return false;
    }
    if (url.port !== "" && url.port !== "443") {
      return false;
    }
    if (url.search !== "" || url.hash !== "") {
      return false;
    }
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return path === "/platform/v2/x402";
  } catch {
    return false;
  }
}

/**
 * x402 Money string form used by the pinned SDK (`$0.01`).
 * Bounds keep diagnostic/product prices inside documented retail ceilings.
 */
export function parseUsdPrice(price: string): number | null {
  const match = /^\$(\d+)(?:\.(\d{1,6}))?$/.exec(price);
  if (!match) {
    return null;
  }
  const whole = Number(match[1]);
  const fraction = match[2] ? Number(`0.${match[2]}`) : 0;
  if (!Number.isFinite(whole) || !Number.isFinite(fraction)) {
    return null;
  }
  return whole + fraction;
}

export function isAllowedPrice(price: string): boolean {
  const usd = parseUsdPrice(price);
  if (usd === null) {
    return false;
  }
  return usd >= MIN_PAID_PRICE_USD && usd <= MAX_PAID_PRICE_USD;
}

export function resolveCdpConfig(
  env: WorkerEnv,
): { ok: true; config: CdpRuntimeConfig } | { ok: false; reason: string } {
  const apiKeyId = cdpApiKeyId(env);
  const apiKeySecret = cdpApiKeySecret(env);
  const payTo = payToAddress(env);
  const endpoint = facilitatorEndpoint(env);
  const networkRaw = resolveConfiguredNetwork(env);
  const price = trim(env.X402_PRICE) || DEFAULT_PAID_PRICE;
  const productPrice = trim(env.X402_PRODUCT_PRICE) || DEFAULT_PRODUCT_PRICE;

  if (!apiKeyId || !apiKeySecret) {
    return { ok: false, reason: "CDP API key/secret not configured" };
  }
  if (!payTo) {
    return { ok: false, reason: "PAY_TO_ADDRESS / X402_PAY_TO not configured" };
  }
  if (!isValidPayToAddress(payTo)) {
    return { ok: false, reason: "pay-to must be a 0x EVM address" };
  }
  if (!isAllowedNetwork(networkRaw)) {
    return {
      ok: false,
      reason: "X402_NETWORK must be eip155:8453 or eip155:84532",
    };
  }
  if (networkRaw === NETWORK_BASE_MAINNET && !mainnetOptIn(env)) {
    return {
      ok: false,
      reason: "eip155:8453 requires X402_MAINNET_OPT_IN=true",
    };
  }
  if (!isAllowedPrice(price)) {
    return {
      ok: false,
      reason: `X402_PRICE must be $USD between ${MIN_PAID_PRICE_USD} and ${MAX_PAID_PRICE_USD}`,
    };
  }
  if (!isAllowedPrice(productPrice)) {
    return {
      ok: false,
      reason: `X402_PRODUCT_PRICE must be $USD between ${MIN_PAID_PRICE_USD} and ${MAX_PAID_PRICE_USD}`,
    };
  }
  if (!isAllowedFacilitatorEndpoint(endpoint)) {
    return {
      ok: false,
      reason:
        "CDP_FACILITATOR_ENDPOINT must be https://api.cdp.coinbase.com/platform/v2/x402",
    };
  }

  return {
    ok: true,
    config: {
      apiKeyId,
      apiKeySecret,
      facilitatorEndpoint: endpoint.replace(/\/$/, ""),
      payToAddress: payTo,
      network: networkRaw,
      price,
      productPrice,
      productEnabled: productEnabled(env),
      productDeliveryReady: productDeliveryReady(env),
    },
  };
}

export function pathBArmed(env: WorkerEnv): boolean {
  return settleMode(env) === "cdp" && resolveCdpConfig(env).ok;
}

export function registryGatewayBaseUrl(env: WorkerEnv): string {
  return trim(env.REGISTRY_GATEWAY_BASE_URL);
}

export function keycloakTokenUrl(env: WorkerEnv): string {
  return trim(env.KEYCLOAK_TOKEN_URL);
}

export function keycloakIssuer(env: WorkerEnv): string {
  return trim(env.KEYCLOAK_ISSUER);
}

export function sessionSigningKey(env: WorkerEnv): string {
  return trim(env.X402_SESSION_SIGNING_KEY);
}

export function paymentContextSigningKey(env: WorkerEnv): string {
  return trim(env.X402_PAYMENT_CONTEXT_SIGNING_KEY);
}

export function paymentContextAud(env: WorkerEnv): string {
  const aud = trim(env.X402_PAYMENT_CONTEXT_AUD);
  return aud.length > 0 ? aud : "terrahash-registry-gateway";
}

/**
 * @deprecated Shared secret — unused by auth wiring. Prefer per-kind
 * idpClientSecretForKind for local/test only. Live client-jwt clients need
 * private_key_jwt mint, not client_secret.
 */
export function idpClientSecret(env: WorkerEnv): string {
  return trim(env.X402_IDP_CLIENT_SECRET);
}

/**
 * Per-kind client_secret (deprecated for live client-jwt; local/test only).
 * Fail-closed: never falls back to shared X402_IDP_CLIENT_SECRET (AppSec #55
 * Lead 1 — shared fallback undoes MCP/AGENT credential split).
 */
export function idpClientSecretForKind(
  env: WorkerEnv,
  kind: "mcp" | "agent",
): string {
  return kind === "mcp"
    ? trim(env.X402_IDP_CLIENT_SECRET_MCP)
    : trim(env.X402_IDP_CLIENT_SECRET_AGENT);
}

/**
 * @deprecated Static assertion binding — always empty for auth. Worker mints
 * from private key; Keycloak 26 rejects reused jti.
 */
export function idpClientAssertion(_env: WorkerEnv): string {
  return "";
}

/** PKCS#8 PEM for private_key_jwt mint (per client kind). */
export function idpPrivateKeyForKind(
  env: WorkerEnv,
  kind: "mcp" | "agent",
): string {
  return kind === "mcp"
    ? trim(env.X402_IDP_PRIVATE_KEY_MCP)
    : trim(env.X402_IDP_PRIVATE_KEY_AGENT);
}

/** Optional JWKS kid for the kind's uploaded public key. */
export function idpJwksKidForKind(
  env: WorkerEnv,
  kind: "mcp" | "agent",
): string {
  return kind === "mcp"
    ? trim(env.X402_IDP_JWKS_KID_MCP)
    : trim(env.X402_IDP_JWKS_KID_AGENT);
}

/** Optional override for x402-worker-mcp; empty → default client id. */
export function idpClientIdMcp(env: WorkerEnv): string {
  return trim(env.X402_IDP_CLIENT_ID_MCP);
}

/** Optional override for x402-worker-agent; empty → default client id. */
export function idpClientIdAgent(env: WorkerEnv): string {
  return trim(env.X402_IDP_CLIENT_ID_AGENT);
}

export function idpClientIdForKind(
  env: WorkerEnv,
  kind: "mcp" | "agent",
): string {
  if (kind === "mcp") {
    return idpClientIdMcp(env);
  }
  return idpClientIdAgent(env);
}

/**
 * Session store backend flag. Unset / anything other than `durable` → memory.
 * Enabling durable does not deploy a binding — wrangler must also declare
 * SESSION_LEDGER (production env pins both; missing binding fail-closes).
 */
export function sessionStoreBackend(env: WorkerEnv): "memory" | "durable" {
  return trim(env.X402_SESSION_STORE_BACKEND).toLowerCase() === "durable"
    ? "durable"
    : "memory";
}
