/**
 * Paid paths 404 on workers.dev so a CDP settle cannot catalog that host.
 * `/healthz` is not a paid path and stays available for operator checks.
 *
 * The request URL hostname is the Host Cloudflare presents to the Worker.
 * A Host header that is itself a workers.dev name is also closed. This does
 * not read `X-Forwarded-Host`.
 */

const PAID_PATH = "/v1/paid";

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, "");
}

/** True for `workers.dev` and any `*.workers.dev` hostname. */
export function isWorkersDevHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host === "workers.dev" || host.endsWith(".workers.dev");
}

/**
 * True for `/v1/paid` and `/v1/paid/*`, including a single percent-decoding
 * of the pathname, a trailing slash, and any letter case. The session
 * matcher is case-insensitive, so `/V1/PAID/mcp/...` is the same paid route.
 * Does not match `/v1/paid-other`.
 */
export function isPaidGatewayPath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    path = pathname;
  }
  if (path.length > 1 && path.endsWith("/")) {
    path = path.slice(0, -1);
  }
  path = path.toLowerCase();
  return path === PAID_PATH || path.startsWith(`${PAID_PATH}/`);
}

function hostnameFromHostHeader(hostHeader: string): string | null {
  const trimmed = hostHeader.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    return new URL(`http://${trimmed}`).hostname;
  } catch {
    return null;
  }
}

/**
 * Paid route should 404 when the request URL or Host header is workers.dev.
 */
export function paidRouteBlockedFor(
  requestUrl: string,
  hostHeader: string | null,
): boolean {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return false;
  }
  if (!isPaidGatewayPath(url.pathname)) {
    return false;
  }
  if (isWorkersDevHostname(url.hostname)) {
    return true;
  }
  if (!hostHeader) {
    return false;
  }
  const headerHost = hostnameFromHostHeader(hostHeader);
  return headerHost !== null && isWorkersDevHostname(headerHost);
}

export function paidRouteBlockedOnWorkersDev(request: Request): boolean {
  return paidRouteBlockedFor(request.url, request.headers.get("host"));
}
