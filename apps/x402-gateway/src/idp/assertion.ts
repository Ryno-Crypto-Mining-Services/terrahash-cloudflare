/**
 * RFC 7523 private_key_jwt client_assertion mint for Keycloak.
 *
 * Keycloak 26 client-jwt clients require a fresh assertion per token
 * request (single-use jti). The Worker holds the PKCS#8 private key in a
 * secret binding and signs a short-lived RS256 JWT — never a reusable
 * pre-signed assertion string.
 */

/** Default assertion lifetime (seconds). Keep ≤ Keycloak max.exp. */
export const PRIVATE_KEY_JWT_DEFAULT_LIFETIME_SEC = 60;

/** Hard cap so a misconfigured lifetime cannot exceed Keycloak max.exp. */
export const PRIVATE_KEY_JWT_MAX_LIFETIME_SEC = 300;

export type PrivateKeyJwtMintInput = {
  clientId: string;
  /** Keycloak issuer URL preferred; token URL also accepted by Keycloak. */
  audience: string;
  /** PKCS#8 PEM (RSA). */
  privateKeyPem: string;
  /** Optional JWKS kid to embed in the JWT header. */
  kid?: string;
  lifetimeSeconds?: number;
  nowMs?: () => number;
  jti?: () => string;
};

export type PrivateKeyJwtMintResult =
  | { ok: true; assertion: string; jti: string; exp: number }
  | { ok: false; reason: string };

function base64UrlEncode(data: ArrayBuffer | string): string {
  const bytes =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : new Uint8Array(data);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer | null {
  const trimmed = pem.trim();
  if (!trimmed.includes("BEGIN") || !trimmed.includes("PRIVATE KEY")) {
    return null;
  }
  const cleaned = trimmed
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return null;
  }
  try {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out.buffer;
  } catch {
    return null;
  }
}

async function importPkcs8Rsa(pem: string): Promise<CryptoKey | null> {
  const buffer = pemToArrayBuffer(pem);
  if (!buffer) {
    return null;
  }
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      buffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    return null;
  }
}

/**
 * Sign a short-lived client_assertion JWT (iss=sub=client_id, unique jti).
 */
export async function mintPrivateKeyJwtAssertion(
  input: PrivateKeyJwtMintInput,
): Promise<PrivateKeyJwtMintResult> {
  const clientId = input.clientId.trim();
  const audience = input.audience.trim();
  if (!clientId) {
    return { ok: false, reason: "keycloak_assertion_client_id_missing" };
  }
  if (!audience) {
    return { ok: false, reason: "keycloak_assertion_audience_missing" };
  }
  const key = await importPkcs8Rsa(input.privateKeyPem);
  if (!key) {
    return { ok: false, reason: "keycloak_assertion_private_key_invalid" };
  }

  const lifetimeRaw =
    typeof input.lifetimeSeconds === "number" && input.lifetimeSeconds > 0
      ? Math.floor(input.lifetimeSeconds)
      : PRIVATE_KEY_JWT_DEFAULT_LIFETIME_SEC;
  const lifetime = Math.min(lifetimeRaw, PRIVATE_KEY_JWT_MAX_LIFETIME_SEC);
  const nowSec = Math.floor((input.nowMs ?? Date.now)() / 1000);
  const jti = (input.jti ?? (() => crypto.randomUUID()))().trim();
  if (!jti) {
    return { ok: false, reason: "keycloak_assertion_jti_missing" };
  }
  const exp = nowSec + lifetime;
  const header: Record<string, string> = {
    alg: "RS256",
    typ: "JWT",
  };
  const kid = input.kid?.trim();
  if (kid) {
    header.kid = kid;
  }
  const payload = {
    iss: clientId,
    sub: clientId,
    aud: audience,
    jti,
    iat: nowSec,
    exp,
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  let signature: ArrayBuffer;
  try {
    signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(signingInput),
    );
  } catch {
    return { ok: false, reason: "keycloak_assertion_sign_failed" };
  }
  return {
    ok: true,
    assertion: `${signingInput}.${base64UrlEncode(signature)}`,
    jti,
    exp,
  };
}
