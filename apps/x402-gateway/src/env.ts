/**
 * Worker env for dual-mode x402 gateway.
 *
 * Default settle mode is stub (deployable, no settle). CDP Path B arms only
 * when X402_SETTLE_MODE=cdp and Elvis has set Worker secrets.
 */

export type Caip2Network = `${string}:${string}`;
export type SettleMode = "stub" | "cdp";

export const DEFAULT_CDP_FACILITATOR_ENDPOINT =
  "https://api.cdp.coinbase.com/platform/v2/x402";

export const DEFAULT_PAID_PRICE = "$0.01";
export const DEFAULT_NETWORK: Caip2Network = "eip155:8453";
export const PAID_PING_PATH = "/v1/paid/ping";
/** @x402/hono v2 route key — method + path (path-only becomes verb `*`). */
export const PAID_PING_ROUTE = `GET ${PAID_PING_PATH}` as const;

export type WorkerEnv = {
  MONETIZATION_GATEWAY_MODE?: string;
  SERVICE_NAME?: string;
  X402_SETTLE_MODE?: string;
  X402_NETWORK?: string;
  X402_PRICE?: string;
  CDP_API_KEY?: string;
  CDP_API_SECRET?: string;
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  CDP_FACILITATOR_ENDPOINT?: string;
  PAY_TO_ADDRESS?: string;
};

export type CdpRuntimeConfig = {
  apiKeyId: string;
  apiKeySecret: string;
  facilitatorEndpoint: string;
  payToAddress: `0x${string}`;
  network: Caip2Network;
  price: string;
};

function trim(value: string | undefined): string {
  return value?.trim() ?? "";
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
  return trim(env.PAY_TO_ADDRESS);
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

/**
 * Facilitator host must remain Coinbase CDP so JWT audience/host matches
 * createFacilitatorConfig auth. Reject arbitrary facilitator URLs.
 */
export function isAllowedFacilitatorEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === "https:" &&
      url.hostname === "api.cdp.coinbase.com" &&
      url.pathname.startsWith("/platform/v2/x402")
    );
  } catch {
    return false;
  }
}

export function resolveCdpConfig(
  env: WorkerEnv,
): { ok: true; config: CdpRuntimeConfig } | { ok: false; reason: string } {
  const apiKeyId = cdpApiKeyId(env);
  const apiKeySecret = cdpApiKeySecret(env);
  const payTo = payToAddress(env);
  const endpoint = facilitatorEndpoint(env);
  const networkRaw = trim(env.X402_NETWORK) || DEFAULT_NETWORK;
  const price = trim(env.X402_PRICE) || DEFAULT_PAID_PRICE;

  if (!apiKeyId || !apiKeySecret) {
    return { ok: false, reason: "CDP API key/secret not configured" };
  }
  if (!payTo) {
    return { ok: false, reason: "PAY_TO_ADDRESS not configured" };
  }
  if (!isValidPayToAddress(payTo)) {
    return { ok: false, reason: "PAY_TO_ADDRESS must be a 0x EVM address" };
  }
  if (!isCaip2Network(networkRaw)) {
    return {
      ok: false,
      reason: "X402_NETWORK must be CAIP-2 (e.g. eip155:8453)",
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
    },
  };
}

export function pathBArmed(env: WorkerEnv): boolean {
  return settleMode(env) === "cdp" && resolveCdpConfig(env).ok;
}
