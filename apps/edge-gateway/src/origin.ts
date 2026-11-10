import { stripUntrustedIdentityHeaders } from "./headers";

export const ORIGIN_AUTH_HEADER = "X-Autopilot-Origin-Auth";
export const EDGE_TENANT_HEADER = "X-Autopilot-Tenant-Id";
export const EDGE_PRINCIPAL_HEADER = "X-Autopilot-Principal-Id";
export const EDGE_GATEWAY_HEADER = "X-Autopilot-Gateway-Context";

export type OriginProxyEnv = {
  ORIGIN_BASE_URL?: string;
  ORIGIN_AUTH_SECRET?: string;
  ORIGIN_PROXY_PATHS?: string;
  EDGE_TENANT_ID?: string;
  EDGE_PRINCIPAL_ID?: string;
  MONETIZATION_GATEWAY_MODE?: string;
};

/** Paths the Worker may forward when ORIGIN_BASE_URL is configured. */
export function parseProxyPaths(raw: string | undefined): ReadonlySet<string> {
  const defaults = ["/v1/invocations"];
  if (raw === undefined || raw.trim() === "") {
    return new Set(defaults);
  }
  const paths = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("/") && !part.includes("://"));
  return new Set(paths.length > 0 ? paths : defaults);
}

export function originBaseUrl(env: OriginProxyEnv): string | null {
  const value = env.ORIGIN_BASE_URL?.trim();
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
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
 * Attaches the shared-secret origin auth header and optional edge tenant
 * stubs. Does not mint PAYMENT-CONTEXT (Monetization Gateway owns 402).
 * Buffers the inbound body so the outbound Request stays in this isolate.
 */
export async function buildOriginRequest(
  request: Request,
  env: OriginProxyEnv,
  requestId: string,
): Promise<Request | null> {
  const base = originBaseUrl(env);
  const secret = env.ORIGIN_AUTH_SECRET?.trim();
  if (base === null || !secret) {
    return null;
  }

  const inbound = new URL(request.url);
  const target = new URL(`${base}${inbound.pathname}${inbound.search}`);
  const headers = stripUntrustedIdentityHeaders(request.headers);
  headers.set(ORIGIN_AUTH_HEADER, secret);
  headers.set(EDGE_TENANT_HEADER, env.EDGE_TENANT_ID?.trim() || "local");
  headers.set(EDGE_PRINCIPAL_HEADER, env.EDGE_PRINCIPAL_ID?.trim() || "local");
  headers.set(
    EDGE_GATEWAY_HEADER,
    env.MONETIZATION_GATEWAY_MODE?.trim() || "stub",
  );
  headers.set("X-Request-ID", requestId);
  // Hop-by-hop / compression noise from the client edge path.
  headers.delete("host");
  headers.delete("cf-connecting-ip");
  headers.delete("cf-ray");
  headers.delete("content-length");

  const body =
    request.method === "GET" || request.method === "HEAD"
      ? null
      : await request.arrayBuffer();

  return new Request(target.toString(), {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });
}
