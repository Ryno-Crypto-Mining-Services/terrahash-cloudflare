/**
 * Layer B Worker-signed session JWT (Worker-only).
 *
 * Never forwarded upstream. Client presents it as X-TerraHash-Session-Token.
 * Counters in SessionStore are keyed by jti.
 */

import type { PaidRouteKind } from "./paid-routes";

export const LAYER_B_ISS = "terrahash-x402-gateway";
export const LAYER_B_AUD = "terrahash-x402-session";
export const LAYER_B_VER = 1 as const;

export type LayerBClaims = {
  iss: typeof LAYER_B_ISS;
  aud: typeof LAYER_B_AUD;
  sub: string;
  jti: string;
  scope: string;
  kind: PaidRouteKind;
  slug: string;
  price: string;
  settle_ref: string;
  grant_id: string;
  iat: number;
  nbf: number;
  exp: number;
  cap: number;
  ver: typeof LAYER_B_VER;
};

export function layerBScope(kind: PaidRouteKind, slug: string): string {
  return `x402.session:${kind}:${slug}`;
}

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

function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad =
    padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signLayerBJwt(
  claims: LayerBClaims,
  signingKey: string,
): Promise<string> {
  const header = { alg: "HS256", typ: "JWT" };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const key = await importHmacKey(signingKey);
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export type LayerBVerifyResult =
  | { ok: true; claims: LayerBClaims }
  | { ok: false; reason: string; claims?: LayerBClaims };

export async function verifyLayerBJwt(
  token: string,
  signingKey: string,
  expect: { kind: PaidRouteKind; slug: string; price: string },
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<LayerBVerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "layer_b_malformed" };
  }
  const [encodedHeader, encodedPayload, encodedSig] = parts;
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const key = await importHmacKey(signingKey);
  const sigBytes = base64UrlDecode(encodedSig);
  const sigCopy = new Uint8Array(sigBytes.byteLength);
  sigCopy.set(sigBytes);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigCopy,
    new TextEncoder().encode(signingInput),
  );
  if (!valid) {
    return { ok: false, reason: "layer_b_bad_sig" };
  }

  let claims: LayerBClaims;
  try {
    claims = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(encodedPayload)),
    ) as LayerBClaims;
  } catch {
    return { ok: false, reason: "layer_b_bad_payload" };
  }

  if (claims.iss !== LAYER_B_ISS || claims.aud !== LAYER_B_AUD) {
    return { ok: false, reason: "layer_b_iss_aud" };
  }
  if (claims.ver !== LAYER_B_VER) {
    return { ok: false, reason: "layer_b_ver" };
  }
  if (claims.kind !== expect.kind || claims.slug !== expect.slug) {
    return { ok: false, reason: "layer_b_wrong_slug" };
  }
  if (claims.scope !== layerBScope(expect.kind, expect.slug)) {
    return { ok: false, reason: "layer_b_scope_mismatch" };
  }
  if (typeof claims.exp !== "number" || nowSec >= claims.exp) {
    return { ok: false, reason: "layer_b_expired" };
  }
  if (typeof claims.nbf === "number" && nowSec < claims.nbf) {
    return { ok: false, reason: "layer_b_nbf" };
  }
  if (typeof claims.jti !== "string" || claims.jti.length === 0) {
    return { ok: false, reason: "layer_b_missing_jti" };
  }
  if (
    typeof claims.settle_ref !== "string" ||
    !claims.settle_ref.startsWith("tx:")
  ) {
    return { ok: false, reason: "layer_b_settle_ref" };
  }
  if (claims.price !== expect.price) {
    return { ok: false, reason: "layer_b_price_mismatch", claims };
  }
  return { ok: true, claims };
}

export function buildLayerBClaims(input: {
  payerCaip10: string;
  kind: PaidRouteKind;
  slug: string;
  price: string;
  settleRef: string;
  grantId: string;
  windowSeconds: number;
  cap: number;
  nowSec?: number;
  jti?: string;
}): LayerBClaims {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  return {
    iss: LAYER_B_ISS,
    aud: LAYER_B_AUD,
    sub: input.payerCaip10,
    jti: input.jti ?? crypto.randomUUID(),
    scope: layerBScope(input.kind, input.slug),
    kind: input.kind,
    slug: input.slug,
    price: input.price,
    settle_ref: input.settleRef,
    grant_id: input.grantId,
    iat: now,
    nbf: now,
    exp: now + input.windowSeconds,
    cap: input.cap,
    ver: LAYER_B_VER,
  };
}

/**
 * Re-sign Layer B claims from a persisted grant (no stored bearer).
 * Preserves jti + exp; refreshes iat/nbf to nowSec.
 */
export function buildLayerBClaimsFromGrant(
  grant: {
    jti: string;
    payer: string;
    kind: PaidRouteKind;
    slug: string;
    price: string;
    settleRef: string;
    grantId: string;
    expiresAtMs: number;
    callCap: number;
  },
  nowSec: number = Math.floor(Date.now() / 1000),
): LayerBClaims {
  return {
    iss: LAYER_B_ISS,
    aud: LAYER_B_AUD,
    sub: grant.payer,
    jti: grant.jti,
    scope: layerBScope(grant.kind, grant.slug),
    kind: grant.kind,
    slug: grant.slug,
    price: grant.price,
    settle_ref: grant.settleRef,
    grant_id: grant.grantId,
    iat: nowSec,
    nbf: nowSec,
    exp: Math.floor(grant.expiresAtMs / 1000),
    cap: grant.callCap,
    ver: LAYER_B_VER,
  };
}
