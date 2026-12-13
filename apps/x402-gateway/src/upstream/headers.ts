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
  // Proxy credentials and custom client identity claims.
  "proxy-authorization",
  "x-user-id",
  "x-scope",
  // Caller must not pin or replay an upstream MCP session under the
  // shared Keycloak machine credential. RegistryGatewayForwarder primes an
  // ephemeral mcp-session-id for tools/call instead (see mcp-session.ts).
  "mcp-session-id",
  // Protocol version is Worker-authored from initialize negotiation; never
  // trust a client-supplied MCP-Protocol-Version on the public edge.
  "mcp-protocol-version",
  // A2A service parameters are Worker-authored for agent hops; never forward
  // client A2A-Version / A2A-Extensions onto the shared machine credential.
  "a2a-version",
  "a2a-extensions",
  // Client-forged payment / session headers
  "x-terrahash-payment-context",
  "x-terrahash-session-token",
  "payment-signature",
  "x-payment",
  // Hop-by-hop / connection reuse (Gate 2 v12): never forward onto registry
  // subrequests. A stale keep-alive after Keycloak→same-host MCP prime was
  // observed as fetch throw ("unavailable") with zero zone registry hits.
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "proxy-connection",
  "host",
  "content-length",
  "accept-encoding",
]);

const STRIP_PREFIXES = [
  "x-autopilot-",
  "cf-access-",
  "x-forwarded-",
  // All Cloudflare edge headers are reserved on Worker subrequests.
  "cf-",
] as const;

/** Upstream response headers that must never reach the public x402 host. */
const RESPONSE_DROP_EXACT = new Set([
  "set-cookie",
  "mcp-session-id",
  // x402 settle proof is Worker-authored only (AppSec #93). An allowlisted
  // registry must not inject PAYMENT-RESPONSE / X-PAYMENT-RESPONSE — buyers
  // treat those as authoritative spend receipts.
  "payment-response",
  "x-payment-response",
  // Worker-authored session metering — never echo registry/client values.
  "x-terrahash-session-calls-remaining",
  "x-terrahash-session-expires-at",
]);
const RESPONSE_DROP_PREFIXES = ["cf-access-", "access-control-"] as const;

export const SIGNED_PAYMENT_HEADER = "X-TerraHash-Payment-Context";
export const SESSION_TOKEN_HEADER = "X-TerraHash-Session-Token";
export const SESSION_CALLS_REMAINING_HEADER =
  "X-TerraHash-Session-Calls-Remaining";
export const SESSION_EXPIRES_AT_HEADER = "X-TerraHash-Session-Expires-At";
export const REQUEST_ID_HEADER = "X-Request-ID";

/**
 * MCP Streamable HTTP (FastMCP / btc-insights) requires both JSON and SSE in
 * Accept. Public x402 clients often send `application/json` only (Worker also
 * rejects client-requested SSE). Rewrite on the registry hop so a paid
 * tools/call is not fail-closed with upstream 406 after settle.
 */
export const REGISTRY_UPSTREAM_ACCEPT = "application/json, text/event-stream";

/**
 * A2A 0.3.0 JSON-RPC binding requires Content-Type application/json.
 * Accept stays JSON-only (no MCP dual SSE negotiation on agent hops).
 */
export const REGISTRY_AGENT_ACCEPT = "application/json";

/** A2A service parameter header (spec §3.2.6 / §3.6). */
export const A2A_VERSION_HEADER = "A2A-Version";

/**
 * Worker-authored A2A Major.Minor for agent registry hops. Autopilot protocol
 * lock pins A2A 0.3.0; empty A2A-Version is interpreted as 0.3, but we set it
 * explicitly so registries that require the header stay compatible.
 */
export const A2A_PROTOCOL_VERSION = "0.3";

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

/** Force registry Accept to the MCP Streamable HTTP dual media type. */
export function applyRegistryUpstreamAccept(headers: Headers): void {
  headers.set("Accept", REGISTRY_UPSTREAM_ACCEPT);
}

/**
 * Worker-authored registry request headers only — do not clone the public
 * client request. Callers attach Authorization, payment, session, and MCP
 * method/protocol as needed.
 *
 * Note: do NOT set `Connection: close`. Cloudflare Workers ignore outbound
 * hop-by-hop Connection/Keep-Alive (`node:http` docs: "Connection headers are
 * not used. Workers will manage connections automatically."). Same-host
 * Keycloak→registry transport mitigation is force-refresh mint immediately
 * before MCP prime (see KeycloakClientCredentials.getAccessToken forceRefresh).
 *
 * Kind matters (AppSec #86 L1): MCP gets dual Accept for FastMCP; agent gets
 * JSON Accept + Worker-authored A2A-Version (never client a2a+json clone).
 */
export function createRegistryOutboundHeaders(
  requestId: string,
  kind: "mcp" | "agent" = "mcp",
): Headers {
  const headers = new Headers();
  switch (kind) {
    case "mcp":
      applyRegistryUpstreamAccept(headers);
      break;
    case "agent":
      headers.set("Accept", REGISTRY_AGENT_ACCEPT);
      headers.set(A2A_VERSION_HEADER, A2A_PROTOCOL_VERSION);
      break;
    default: {
      const _exhaustive: never = kind;
      throw new Error(`unsupported registry kind: ${String(_exhaustive)}`);
    }
  }
  headers.set("content-type", "application/json");
  headers.set(REQUEST_ID_HEADER, requestId);
  return headers;
}

/**
 * True when registry Content-Type is SSE / NDJSON. Dual Accept is required for
 * FastMCP negotiation, but the public Worker always replies JSON (clients may
 * send `Accept: application/json, text/event-stream`; SSE-only is 406).
 */
export function isStreamingUpstreamContentType(
  contentType: string | null,
): boolean {
  if (!contentType) {
    return false;
  }
  const lower = contentType.toLowerCase();
  return (
    lower.includes("text/event-stream") ||
    lower.includes("application/x-ndjson")
  );
}

/** Best-effort cancel so a rejected SSE body does not keep the subrequest open. */
export function cancelUpstreamBody(response: Response): void {
  try {
    const cancelResult = response.body?.cancel();
    if (cancelResult) {
      void cancelResult.catch(() => undefined);
    }
  } catch {
    // Ignore cancel failures; response is already discarded.
  }
}

/**
 * Drop Set-Cookie, cf-access-*, Access-Control-*, and x402 settle-response
 * headers from registry/Access responses so the public Worker host does not
 * inherit CORS, cookies, or origin-forged spend receipts.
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

/** Compact signed JSON envelope for Worker→registry payment context. */
export type SignedPaymentEnvelope = {
  slug: string;
  payer: string;
  settle_ref: string;
  session_exp: number;
  aud: string;
  jti: string;
  /** base64url(HMAC-SHA256) */
  sig: string;
};

/**
 * Build a Worker-signed payment-context header.
 * Requires a non-empty signing key — never emits `unsigned-test`.
 */
export async function buildSignedPaymentHeader(input: {
  slug: string;
  payer: string;
  settleRef: string;
  sessionExp: number;
  aud: string;
  signingKey: string;
}): Promise<string> {
  if (!input.signingKey || input.signingKey.length === 0) {
    throw new Error("payment_context_signing_key_required");
  }
  const envelope: Omit<SignedPaymentEnvelope, "sig"> = {
    slug: input.slug,
    payer: input.payer,
    settle_ref: input.settleRef,
    session_exp: input.sessionExp,
    aud: input.aud,
    jti: crypto.randomUUID(),
  };
  const payload = JSON.stringify(envelope);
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
  const sig = bufferToBase64Url(mac);
  return JSON.stringify({ ...envelope, sig });
}

/**
 * Test-only helper that stamps `sig: "unsigned-test"`.
 * Must never be called from the production forward path.
 */
export async function buildUnsignedPaymentHeaderForTests(input: {
  slug: string;
  payer: string;
  settleRef: string;
  sessionExp: number;
  aud: string;
}): Promise<string> {
  const envelope: SignedPaymentEnvelope = {
    slug: input.slug,
    payer: input.payer,
    settle_ref: input.settleRef,
    session_exp: input.sessionExp,
    aud: input.aud,
    jti: crypto.randomUUID(),
    sig: "unsigned-test",
  };
  return JSON.stringify(envelope);
}

/**
 * Options for payment-context verify. Registry / edge consumers must pass
 * `nowSec` (or rely on default clock) and a durable `acceptJti` so expired
 * or replayed envelopes are rejected. The Worker is the producer of these
 * headers; verify lives here as the shared consumer contract helper.
 */
export type VerifySignedPaymentOptions = {
  /** Unix seconds; defaults to floor(Date.now()/1000). */
  nowSec?: number;
  /**
   * Replay guard: return false if `jti` was already accepted.
   * Callers own durability (in-memory is only for tests / single-isolate).
   */
  acceptJti?: (jti: string) => boolean | Promise<boolean>;
};

/**
 * In-memory jti replay guard for tests and single-isolate consumers.
 * Production registry consumers should back this with durable storage
 * (KV / DO / shared cache) keyed by jti with TTL ≥ session_exp.
 */
export function createJtiReplayGuard(options?: { maxEntries?: number }): {
  accept(jti: string): boolean;
  size(): number;
} {
  const seen = new Set<string>();
  const maxEntries = options?.maxEntries ?? 10_000;
  return {
    accept(jti: string): boolean {
      if (seen.has(jti)) {
        return false;
      }
      if (seen.size >= maxEntries) {
        // Drop arbitrary oldest insertion-order entries to bound memory.
        const overflow = seen.size - maxEntries + 1;
        let dropped = 0;
        for (const key of seen.keys()) {
          if (dropped >= overflow) {
            break;
          }
          seen.delete(key);
          dropped += 1;
        }
      }
      seen.add(jti);
      return true;
    },
    size(): number {
      return seen.size;
    },
  };
}

export async function verifySignedPaymentHeader(
  raw: string,
  signingKey: string,
  expectedAud: string,
  options?: VerifySignedPaymentOptions,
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
  // Reject the legacy unsigned-test sentinel and empty signatures.
  if (!parsed.sig || parsed.sig === "unsigned-test") {
    return null;
  }
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(parsed.session_exp) || parsed.session_exp <= nowSec) {
    return null;
  }
  const { sig, ...rest } = parsed;
  const payload = JSON.stringify(rest);
  let sigBytes: Uint8Array;
  try {
    sigBytes = base64UrlToBuffer(sig);
  } catch {
    return null;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const sigCopy = new Uint8Array(sigBytes.byteLength);
  sigCopy.set(sigBytes);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigCopy,
    new TextEncoder().encode(payload),
  );
  if (!valid) {
    return null;
  }
  if (options?.acceptJti) {
    const accepted = await options.acceptJti(parsed.jti);
    if (!accepted) {
      return null;
    }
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

function base64UrlToBuffer(input: string): Uint8Array {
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
