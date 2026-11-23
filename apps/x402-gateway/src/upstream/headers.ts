/**
 * Strip caller identity/payment headers and attach Worker-authored headers
 * before registry forward (ADR).
 */

const STRIP_EXACT = new Set([
  "authorization",
  "payment-context",
  "cf-access-client-id",
  "cf-access-client-secret",
  "cf-access-jwt-assertion",
  "cf-access-authenticated-user-email",
  "cookie",
  "x-api-key",
  // Spoofable identity / hop headers (same spirit as edge-gateway).
  "x-forwarded-user",
  "x-forwarded-email",
  "x-forwarded-preferred-username",
  "x-forwarded-access-token",
  "x-forwarded-host",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
  // Caller must not pin or replay an upstream MCP session under the
  // shared Keycloak machine credential.
  "mcp-session-id",
  // Client-forged payment / session headers
  "x-terrahash-payment-context",
  "x-terrahash-session-token",
  "payment-signature",
  "x-payment",
]);

const STRIP_PREFIXES = ["x-autopilot-", "cf-access-", "x-forwarded-"] as const;

/** Upstream response headers that must never reach the public x402 host. */
const RESPONSE_DROP_EXACT = new Set(["set-cookie", "mcp-session-id"]);
const RESPONSE_DROP_PREFIXES = ["cf-access-", "access-control-"] as const;

export const SIGNED_PAYMENT_HEADER = "X-TerraHash-Payment-Context";
export const SESSION_TOKEN_HEADER = "X-TerraHash-Session-Token";
export const REQUEST_ID_HEADER = "X-Request-ID";

export function stripCallerIdentityHeaders(source: Headers): Headers {
  const headers = new Headers();
  source.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (STRIP_EXACT.has(lower)) {
      return;
    }
    if (STRIP_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      return;
    }
    headers.append(name, value);
  });
  return headers;
}

/**
 * Drop Set-Cookie, cf-access-*, and Access-Control-* from registry/Access
 * responses so the public Worker host does not inherit CORS or cookies.
 */
export function sanitizeUpstreamResponseHeaders(source: Headers): Headers {
  const headers = new Headers();
  source.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (RESPONSE_DROP_EXACT.has(lower)) {
      return;
    }
    if (RESPONSE_DROP_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      return;
    }
    headers.append(name, value);
  });
  return headers;
}

/** Compact unsigned JSON envelope used when signing key is unset (tests). */
export type SignedPaymentEnvelope = {
  slug: string;
  payer: string;
  settle_ref: string;
  session_exp: number;
  aud: string;
  jti: string;
  /** base64url(HMAC-SHA256) or "unsigned-test" */
  sig: string;
};

export async function buildSignedPaymentHeader(input: {
  slug: string;
  payer: string;
  settleRef: string;
  sessionExp: number;
  aud: string;
  signingKey?: string;
}): Promise<string> {
  const envelope: Omit<SignedPaymentEnvelope, "sig"> = {
    slug: input.slug,
    payer: input.payer,
    settle_ref: input.settleRef,
    session_exp: input.sessionExp,
    aud: input.aud,
    jti: crypto.randomUUID(),
  };
  const payload = JSON.stringify(envelope);
  let sig = "unsigned-test";
  if (input.signingKey && input.signingKey.length > 0) {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(input.signingKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(payload),
    );
    sig = bufferToBase64Url(mac);
  }
  return JSON.stringify({ ...envelope, sig });
}

export async function verifySignedPaymentHeader(
  raw: string,
  signingKey: string,
  expectedAud: string,
): Promise<SignedPaymentEnvelope | null> {
  let parsed: SignedPaymentEnvelope;
  try {
    parsed = JSON.parse(raw) as SignedPaymentEnvelope;
  } catch {
    return null;
  }
  if (
    typeof parsed.slug !== "string" ||
    typeof parsed.payer !== "string" ||
    typeof parsed.settle_ref !== "string" ||
    typeof parsed.session_exp !== "number" ||
    typeof parsed.aud !== "string" ||
    typeof parsed.jti !== "string" ||
    typeof parsed.sig !== "string"
  ) {
    return null;
  }
  if (parsed.aud !== expectedAud) {
    return null;
  }
  const { sig, ...rest } = parsed;
  const payload = JSON.stringify(rest);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  const expected = bufferToBase64Url(mac);
  if (expected !== sig) {
    return null;
  }
  return parsed;
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
