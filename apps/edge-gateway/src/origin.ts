import { stripUntrustedIdentityHeaders } from "./headers";

export const ORIGIN_AUTH_HEADER = "X-Autopilot-Origin-Auth";
export const EDGE_TENANT_HEADER = "X-Autopilot-Tenant-Id";
export const EDGE_PRINCIPAL_HEADER = "X-Autopilot-Principal-Id";
export const EDGE_GATEWAY_HEADER = "X-Autopilot-Gateway-Context";
/** Access service-token headers for Access-protected Tunnel origins. */
export const CF_ACCESS_CLIENT_ID_HEADER = "CF-Access-Client-Id";
export const CF_ACCESS_CLIENT_SECRET_HEADER = "CF-Access-Client-Secret";
export const MAX_ORIGIN_REQUEST_BODY_BYTES = 1_048_576;

export class OriginRequestBodyTooLargeError extends Error {
  constructor() {
    super("origin proxy request body exceeds the maximum size");
    this.name = "OriginRequestBodyTooLargeError";
  }
}

export type OriginProxyEnv = {
  ORIGIN_BASE_URL?: string;
  ORIGIN_AUTH_SECRET?: string;
  /**
   * Access service-token Client ID for Access-gated origins (Tunnel hostnames).
   * Pair with CF_ACCESS_CLIENT_SECRET; both or neither — never one alone.
   */
  CF_ACCESS_CLIENT_ID?: string;
  /**
   * Access service-token Client Secret. Sent as CF-Access-Client-Secret.
   * Never commit; Dashboard/Wrangler secret only.
   */
  CF_ACCESS_CLIENT_SECRET?: string;
  ORIGIN_PROXY_PATHS?: string;
  EDGE_TENANT_ID?: string;
  EDGE_PRINCIPAL_ID?: string;
  /**
   * `stub` (default): forward PAYMENT-CONTEXT if present; do not require it.
   * `allowlisted`: defense-in-depth — refuse proxy without PAYMENT-CONTEXT.
   * Live Monetization Gateway challenge/settle is configured at the zone edge
   * (Dashboard), not inside this Worker.
   */
  MONETIZATION_GATEWAY_MODE?: string;
};

export type AccessServiceTokenHeaders =
  | { readonly kind: "none" }
  | {
      readonly kind: "pair";
      readonly clientId: string;
      readonly clientSecret: string;
    }
  | { readonly kind: "incomplete" };

/**
 * Resolve Access service-token credentials for the origin forward.
 *
 * Both secrets → attach headers. Neither → local/Access-off origins.
 * Exactly one → misconfiguration (caller must refuse the proxy).
 */
export function accessServiceTokenHeaders(
  env: OriginProxyEnv,
): AccessServiceTokenHeaders {
  const clientId = env.CF_ACCESS_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.CF_ACCESS_CLIENT_SECRET?.trim() ?? "";
  if (!clientId && !clientSecret) {
    return { kind: "none" };
  }
  if (!clientId || !clientSecret) {
    return { kind: "incomplete" };
  }
  return { kind: "pair", clientId, clientSecret };
}

export const PAYMENT_CONTEXT_HEADER = "PAYMENT-CONTEXT";

export type MonetizationGatewayMode = "stub" | "allowlisted";

export function monetizationGatewayMode(
  env: OriginProxyEnv,
): MonetizationGatewayMode {
  const raw = env.MONETIZATION_GATEWAY_MODE?.trim().toLowerCase();
  if (raw === "allowlisted" || raw === "live" || raw === "mg") {
    return "allowlisted";
  }
  return "stub";
}

export function requiresPaymentContext(env: OriginProxyEnv): boolean {
  return monetizationGatewayMode(env) === "allowlisted";
}

/**
 * Structural PAYMENT-CONTEXT gate for allowlisted mode.
 *
 * Rejects trivial forgeries such as `PAYMENT-CONTEXT: x`. This is not
 * cryptographic verification — MG (zone) and/or Autopilot JWKS admit remain
 * the signature authorities. Compact JWT = three non-empty base64url segments.
 */
export function isPlausiblePaymentContextJwt(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 3) {
    return false;
  }
  return parts.every(
    (part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part),
  );
}

/** Paths the Worker may forward when ORIGIN_BASE_URL is configured. */
export function parseProxyPaths(raw: string | undefined): ReadonlySet<string> {
  const defaults = ["/v1/invocations"];
  if (raw === undefined) {
    return new Set(defaults);
  }
  const paths = raw.split(",").map((part) => part.trim());
  if (
    paths.length === 0 ||
    paths.some((path) => !path.startsWith("/") || path.includes("://"))
  ) {
    return new Set();
  }
  return new Set(paths);
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const ipv4Parts = normalized.split(".");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    (ipv4Parts.length === 4 && ipv4Parts[0] === "127")
  );
}

export function originBaseUrl(env: OriginProxyEnv): string | null {
  const value = env.ORIGIN_BASE_URL?.trim();
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopbackHostname(url.hostname))
    ) {
      return null;
    }
    // Refuse open-ended URL construction; base only.
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

export function shouldProxyPath(
  pathname: string,
  env: OriginProxyEnv,
): boolean {
  if (originBaseUrl(env) === null) {
    return false;
  }
  return parseProxyPaths(env.ORIGIN_PROXY_PATHS).has(pathname);
}

/**
 * Build the authenticated origin Request.
 *
 * Attaches the shared-secret origin auth header, optional Access service-token
 * headers for Access-gated Tunnel origins, and edge tenant stubs. Does not
 * mint PAYMENT-CONTEXT (Monetization Gateway owns 402). Buffers the inbound
 * body only after enforcing the configured byte limit.
 */
export async function buildOriginRequest(
  request: Request,
  env: OriginProxyEnv,
  requestId: string,
): Promise<Request | null> {
  const base = originBaseUrl(env);
  const secret = env.ORIGIN_AUTH_SECRET?.trim();
  const accessToken = accessServiceTokenHeaders(env);
  if (base === null || !secret || accessToken.kind === "incomplete") {
    return null;
  }

  let body: ArrayBuffer | null = null;
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > MAX_ORIGIN_REQUEST_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new OriginRequestBodyTooLargeError();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    body = bytes.buffer;
  }

  const inbound = new URL(request.url);
  const target = new URL(`${base}${inbound.pathname}${inbound.search}`);
  const headers = stripUntrustedIdentityHeaders(request.headers);
  headers.set(ORIGIN_AUTH_HEADER, secret);
  headers.set(EDGE_TENANT_HEADER, env.EDGE_TENANT_ID?.trim() || "local");
  headers.set(EDGE_PRINCIPAL_HEADER, env.EDGE_PRINCIPAL_ID?.trim() || "local");
  headers.set(EDGE_GATEWAY_HEADER, monetizationGatewayMode(env));
  headers.set("X-Request-ID", requestId);
  switch (accessToken.kind) {
    case "none":
      break;
    case "pair":
      headers.set(CF_ACCESS_CLIENT_ID_HEADER, accessToken.clientId);
      headers.set(CF_ACCESS_CLIENT_SECRET_HEADER, accessToken.clientSecret);
      break;
    default: {
      const _exhaustive: never = accessToken;
      return _exhaustive;
    }
  }
  // Hop-by-hop / compression noise from the client edge path.
  headers.delete("host");
  headers.delete("cf-connecting-ip");
  headers.delete("cf-ray");
  headers.delete("content-length");

  return new Request(target.toString(), {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });
}
