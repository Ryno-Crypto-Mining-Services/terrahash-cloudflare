/** Client-supplied identity/auth headers that must never reach Autopilot origin. */
const UNTRUSTED_IDENTITY_HEADERS = [
  "authorization",
  "cookie",
  "x-api-key",
  "x-forwarded-user",
  "x-forwarded-email",
  "x-forwarded-preferred-username",
  "x-forwarded-access-token",
  "x-real-ip",
  "cf-access-authenticated-user-email",
  "cf-access-jwt-assertion",
  "cf-access-client-id",
  "cf-access-client-secret",
] as const;

const AUTOPILOT_PREFIX = "x-autopilot-";

/**
 * Copy request headers for an origin forward while stripping spoofable identity.
 *
 * Removes every `X-Autopilot-*` claim the client may have forged, plus common
 * identity forwarding headers. Caller re-attaches verified service headers.
 * `PAYMENT-CONTEXT` is passed through for MG-minted JWTs; allowlisted mode
 * requires JWT shape at the Worker, and Autopilot must still JWKS-verify
 * when `AUTOPILOT_REQUIRE_PAYMENT_CONTEXT` is enabled (S2/S6). Non-empty
 * alone is not payment proof.
 */
export function stripUntrustedIdentityHeaders(source: Headers): Headers {
  const headers = new Headers();
  source.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith(AUTOPILOT_PREFIX)) {
      return;
    }
    if ((UNTRUSTED_IDENTITY_HEADERS as readonly string[]).includes(lower)) {
      return;
    }
    headers.append(name, value);
  });
  return headers;
}

export function isUntrustedIdentityHeader(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(AUTOPILOT_PREFIX)) {
    return true;
  }
  return (UNTRUSTED_IDENTITY_HEADERS as readonly string[]).includes(lower);
}

/**
 * Copy upstream origin/Access response headers for the public client.
 *
 * Drops Set-Cookie (Access may mint CF_Authorization when strict service
 * token auth is off) and any cf-access-* response headers so callers cannot
 * reuse an Access session against the Tunnel hostname directly.
 */
export function sanitizeUpstreamResponseHeaders(source: Headers): Headers {
  const headers = new Headers();
  source.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === "set-cookie" || lower.startsWith("cf-access-")) {
      return;
    }
    headers.append(name, value);
  });
  return headers;
}
