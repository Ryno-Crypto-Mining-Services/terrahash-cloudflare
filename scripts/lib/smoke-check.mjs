/**
 * Deploy smoke helpers for the configured Worker health URL.
 *
 * When Access/WAF blocks unauthenticated GitHub Actions traffic, set both
 * CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (Access service token) on
 * the GitHub Environment. Local/unprotected smoke keeps both unset.
 *
 * Fail-closed: smoke target hostname is pinned; fetch uses redirect:"error"
 * so CF-Access-* headers are never followed onto a Location host.
 */

export const CF_ACCESS_CLIENT_ID_HEADER = "CF-Access-Client-Id";
export const CF_ACCESS_CLIENT_SECRET_HEADER = "CF-Access-Client-Secret";

/** Only hostname allowed for CLOUDFLARE_WORKER_URL / smoke fetch. */
export const APPROVED_SMOKE_HOSTNAME = "api.rynocrypto.com";

/**
 * @typedef {{
 *   readonly kind: "none"
 * } | {
 *   readonly kind: "pair"
 *   readonly clientId: string
 *   readonly clientSecret: string
 * } | {
 *   readonly kind: "incomplete"
 * }} AccessServiceAuthHeaders
 */

/**
 * Resolve Access service-token credentials for the smoke request.
 *
 * Both set → attach CF-Access-Client-* headers. Neither → unauthenticated.
 * Exactly one → misconfiguration (caller must refuse).
 *
 * @param {{
 *   CF_ACCESS_CLIENT_ID?: string
 *   CF_ACCESS_CLIENT_SECRET?: string
 * }} env
 * @returns {AccessServiceAuthHeaders}
 */
export function accessServiceAuthHeaders(env) {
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

/**
 * Build fetch headers for the smoke request. Never logs credential values.
 *
 * @param {AccessServiceAuthHeaders} auth
 * @returns {Record<string, string> | undefined}
 */
export function smokeRequestHeaders(auth) {
  if (auth.kind === "none") {
    return undefined;
  }
  if (auth.kind === "incomplete") {
    throw new Error(
      "CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must both be set or both omitted for smoke checks.",
    );
  }
  return {
    [CF_ACCESS_CLIENT_ID_HEADER]: auth.clientId,
    [CF_ACCESS_CLIENT_SECRET_HEADER]: auth.clientSecret,
  };
}

/**
 * Fetch init for smoke. redirect:"error" prevents CF-Access-* header
 * forwarding onto a 3xx Location (undici/fetch default is "follow").
 *
 * @param {Record<string, string> | undefined} headers
 * @param {{ timeoutMs?: number }} [options]
 * @returns {RequestInit}
 */
export function smokeFetchInit(headers, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  };
}

/**
 * Validate CLOUDFLARE_WORKER_URL (hostname pin) and append /healthz.
 *
 * @param {string | undefined} rawUrl
 * @returns {URL}
 */
export function resolveSmokeHealthUrl(rawUrl) {
  if (!rawUrl) {
    throw new Error(
      "CLOUDFLARE_WORKER_URL is not configured for this environment.",
    );
  }

  const url = new URL(rawUrl);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "CLOUDFLARE_WORKER_URL must be a plain HTTPS origin or path.",
    );
  }
  if (url.hostname !== APPROVED_SMOKE_HOSTNAME) {
    throw new Error(
      `CLOUDFLARE_WORKER_URL hostname must be ${APPROVED_SMOKE_HOSTNAME}.`,
    );
  }
  const path = url.pathname.replace(/\/+$/, "") || "";
  if (path !== "" && path !== "/") {
    throw new Error(
      "CLOUDFLARE_WORKER_URL must be the approved origin (no extra path).",
    );
  }
  url.pathname = "/healthz";
  return url;
}
