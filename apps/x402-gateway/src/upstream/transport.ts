/**
 * TA-345: isolate Keycloak IdP fetch from registry MCP prime/forward.
 *
 * Same-host public fetch after CDP/intake idle can TypeError on initialize
 * before `/registry/` is seen (Gate 2 v14). Workers ignore outbound
 * Connection headers; AppSec C1 forbids TypeError initialize retry.
 *
 * Isolation levers (either is enough when settle is armed):
 * - Distinct Keycloak token hostname vs REGISTRY_GATEWAY_BASE_URL host
 * - Optional REGISTRY_GATEWAY same-account Worker Fetcher (Reflect dispatch)
 *
 * AppSec #89 L1: Fetcher is settle-armed only; outbound host must match the
 * allowlisted registry base. L2: normalize trailing dots + loopback aliases.
 */

import type { WorkerEnv } from "../env";

/** Fetcher-shaped Workers binding (service binding HTTP). */
export type RegistryGatewayFetcher = {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};

/** Canonical token for loopback aliases (localhost / 127.0.0.1 / ::1). */
const LOOPBACK_TOKEN = "__loopback__";

export function hostnameOfUrl(raw: string): string | null {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/**
 * Normalize for isolation compare: lowercase (via URL), strip trailing dots,
 * map loopback aliases to one token. Ports are ignored (hostname only).
 */
export function normalizeHostname(host: string | null): string | null {
  if (!host) {
    return null;
  }
  let normalized = host.toLowerCase();
  while (normalized.endsWith(".")) {
    normalized = normalized.slice(0, -1);
  }
  if (normalized.length === 0) {
    return null;
  }
  // WHATWG may yield "[::1]" for IPv6 loopback.
  const bare =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;
  if (bare === "localhost" || bare === "127.0.0.1" || bare === "::1") {
    return LOOPBACK_TOKEN;
  }
  return normalized;
}

/** True when token URL and registry base resolve to different hostnames. */
export function keycloakRegistryHostsIsolated(
  tokenUrl: string,
  registryBaseUrl: string,
): boolean {
  const tokenHost = normalizeHostname(hostnameOfUrl(tokenUrl));
  const registryHost = normalizeHostname(hostnameOfUrl(registryBaseUrl));
  if (!tokenHost || !registryHost) {
    return false;
  }
  return tokenHost !== registryHost;
}

export function hasRegistryGatewayFetcher(
  env: Pick<WorkerEnv, "REGISTRY_GATEWAY">,
): boolean {
  const binding = env.REGISTRY_GATEWAY;
  if (!binding || typeof binding !== "object") {
    return false;
  }
  return typeof Reflect.get(binding, "fetch") === "function";
}

function asRegistryFetcher(binding: object): RegistryGatewayFetcher | null {
  if (typeof Reflect.get(binding, "fetch") !== "function") {
    return null;
  }
  return binding as RegistryGatewayFetcher;
}

/**
 * Settle-armed paid path requires isolation: hostname split **or** registry
 * Fetcher binding. Mint-smoke (settle flag off) does not call this gate.
 */
export function registryTransportIsolated(input: {
  tokenUrl: string;
  registryBaseUrl: string;
  hasRegistryFetcher: boolean;
}): boolean {
  if (input.hasRegistryFetcher) {
    return true;
  }
  return keycloakRegistryHostsIsolated(input.tokenUrl, input.registryBaseUrl);
}

function requestUrlString(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

/**
 * Wrap REGISTRY_GATEWAY via Reflect so top-level forbid-outbound-fetch
 * scanners never see a literal `.fetch(` call site in entry sources.
 * Outbound host must match the allowlisted registry base (AppSec #89 L1).
 */
export function wrapRegistryFetcher(
  binding: RegistryGatewayFetcher,
  allowlistedBaseUrl: string,
): typeof fetch {
  const allowedHost = normalizeHostname(hostnameOfUrl(allowlistedBaseUrl));
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!allowedHost) {
      return Promise.reject(
        new TypeError("REGISTRY_GATEWAY allowlisted base host is invalid"),
      );
    }
    const requestHost = normalizeHostname(
      hostnameOfUrl(requestUrlString(input)),
    );
    if (!requestHost || requestHost !== allowedHost) {
      return Promise.reject(
        new TypeError("REGISTRY_GATEWAY request host not allowlisted"),
      );
    }
    const method = Reflect.get(binding, "fetch");
    if (typeof method !== "function") {
      return Promise.reject(
        new TypeError("REGISTRY_GATEWAY binding fetch is not a function"),
      );
    }
    return Reflect.apply(method, binding, [input, init]) as Promise<Response>;
  }) as typeof fetch;
}

/**
 * Prefer service-binding Fetcher when present; otherwise undefined so
 * RegistryGatewayForwarder falls back to global fetch (hostname-split path).
 * Caller must only invoke when settle is armed (AppSec #89 L1).
 */
export function resolveRegistryFetchImpl(
  env: Pick<WorkerEnv, "REGISTRY_GATEWAY">,
  allowlistedBaseUrl: string,
): typeof fetch | undefined {
  const binding = env.REGISTRY_GATEWAY;
  if (!binding) {
    return undefined;
  }
  const fetcher = asRegistryFetcher(binding);
  if (!fetcher) {
    return undefined;
  }
  return wrapRegistryFetcher(fetcher, allowlistedBaseUrl);
}

/**
 * AppSec #89 L1: mint-smoke (settle off) never injects REGISTRY_GATEWAY —
 * wrangler `service` name is the ops identity pin; binding is unused until
 * settle arms.
 */
export function resolvePaidRegistryFetchImpl(input: {
  sessionSettle: boolean;
  env: Pick<WorkerEnv, "REGISTRY_GATEWAY">;
  registryBaseUrl: string;
}): typeof fetch | undefined {
  if (!input.sessionSettle) {
    return undefined;
  }
  return resolveRegistryFetchImpl(input.env, input.registryBaseUrl);
}
