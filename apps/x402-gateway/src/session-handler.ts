/**
 * Per-call paid route handler: POST /v1/paid/:kind/:slug
 *
 * Each paid `tools/call` costs `row.price` and needs its own Exact payment.
 * No session tokens are issued; `X-TerraHash-Session-Token` is ignored (not a
 * credential). Call caps / session windows / ledger rate limits are not used
 * as product meters. `SESSION_LEDGER` / `deps.store` still record spent
 * paydigests (and opening uncharged-failure claims) so replays cannot hop
 * the registry from another isolate after settle.
 *
 * Unpaid requests (no PAYMENT-SIGNATURE / X-Mock-Payment) challenge with 402
 * before JSON-RPC body/method validation so marketplace probes that only POST
 * empty bodies still observe PAYMENT-REQUIRED / accepts. Paid requests keep
 * full body validation (400). Allowlisted `tools/call` name checks still run
 * before 402 when a body parses.
 * An unpaid btc-insights probe that omits `params.name` still challenges
 * 402 (fallback catalog tool, or `?tool=` when that query is allowlisted).
 * Unpaid btc-insights tools/call stays HTTP 402 unless the client opts
 * into the same JSON-RPC tool result on HTTP 200 (`X-X402-MCP-Result: 200`
 * or `?challenge=mcp`). A payment header forces 402.
 * `X402_MCP_EVENT_STREAM_CHALLENGE_200` can also select 200 when Accept
 * includes text/event-stream; that flag is off by default.
 * Absent and null `arguments` are validated as `{}` before any 402.
 * Non-object arguments and unknown tool names return JSON-RPC -32602.
 * Free MCP methods are unchanged. Continuing (non `session_opening`) methods
 * still 402; payment does not open them.
 * Keycloak mint failure / upstream ≥400 / timeout → cancel settle (5xx).
 * Refundable tool errors (validation / upstream-unavailable) return 200
 * JSON-RPC without settle while under the durable uncharged-failure cap.
 * Past that cap (or with `chargeAnyDispatchedCall`), those results settle.
 * Order: IdP probe → verify → durable spent check → registry → settle →
 * durable put. Same-paydigest hops are isolate-coalesced; after settle,
 * durable + isolate replays and coalesce waiters get 402
 * `payment_already_used`.
 */

import { decodePaymentRequiredHeader } from "@x402/core/http";
import {
  assembleKeycloakMintScope,
  isUnexpiredAccessToken,
  KeycloakClientCredentials,
} from "./idp/keycloak";
import {
  buildLayerBClaims,
  buildLayerBClaimsFromGrant,
  signLayerBJwt,
  verifyLayerBJwt,
} from "./layer-b-jwt";
import {
  MCP_PAYMENT_RESULT_QUERY_PARAM,
  MCP_PAYMENT_RESULT_QUERY_VALUE,
  paidMcpToolQuery,
  paidRouteSessionDescription,
} from "./discovery";
import { isFreeMcpMethod, localFreeMcpResponse } from "./mcp-free-responses";
import {
  acceptIncludesEventStream,
  acceptsJson,
  assertMethodHeaderMatch,
  classifyMethod,
  parseJsonRpcBody,
} from "./mcp-method";
import { assertAllowedToolsCall, extractToolsCallName } from "./tool-allowlist";
import {
  invalidParamsBody,
  validateBtcInsightsArguments,
} from "./tool-arguments";
import {
  chargeAnyDispatchedCall,
  refundableToolErrorCategory,
  unchargedFailureCap,
} from "./tool-metering";
import {
  extractPaymentSignature,
  forgetSettledProof,
  paidSessionResourcePath,
  paymentAcceptedMatchesRow,
  paymentResourceAuthorizesOpening,
  paymentSignatureReplayKeys,
  requestCarriesPaymentHeader,
  serverAuthoredSessionResourceUrl,
  settleCacheKey,
} from "./cdp-session-gate";
import {
  findPaidRoute,
  type PaidRouteKind,
  type PaidRouteRow,
} from "./paid-routes";
import { jsonResponse, textResponse } from "./response";
import {
  DurableSessionStore,
  SessionStoreUnavailableError,
} from "./durable-session-store";
import {
  InMemorySessionStore,
  type SessionGrant,
  type SessionStore,
} from "./session-store";
import { RATE_LIMIT_WINDOW_MS } from "./session-ledger-ops";
import {
  encodePaymentResponseFromSettleRef,
  PAYMENT_RESPONSE_HEADER,
} from "./payment-response";
import {
  cancelUpstreamBody,
  sanitizeUpstreamResponseHeaders,
  SESSION_CALLS_REMAINING_HEADER,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_TOKEN_HEADER,
  SIGNED_PAYMENT_HEADER,
} from "./upstream/headers";
import { shouldPrimeMcpSession } from "./upstream/mcp-session";
import {
  coerceSingleEventSseToJsonRpc,
  disposeStreamingUpstream,
  type SseCoerceReason,
} from "./upstream/sse-json";
import {
  isWorkerAuthoredUpstreamError,
  markWorkerAuthoredUpstreamError,
  wasPaidHopDispatched,
  type UpstreamForwarder,
} from "./upstream/types";

/** N2: release on throw only when the paid hop was never marked dispatched. */
function shouldReleaseAfterForwardThrow(err: unknown): boolean {
  return !wasPaidHopDispatched(err);
}

export type SessionPaymentProof = {
  /** CAIP-10 payer (e.g. eip155:84532:0x…). */
  payer: string;
  settleRef: string;
  idempotencyKey: string;
  grantId?: string;
};

/**
 * Verified (not settled) Exact payment for session opening.
 * Opaque `matched` is the facilitator requirement object from verify.
 */
export type VerifiedSessionPayment = {
  payer: string;
  verifyPayer: string | null;
  idempotencyKey: string;
  paymentPayload: unknown;
  matched: unknown;
  cacheKey: string;
  /**
   * Allowlisted tools/call name from the request that verified.
   * A bare session resource does not name a tool, so settle uses this
   * instead of re-reading the payment resource query or fragment.
   */
  toolName?: string | null;
};

function proofFromGrant(grant: SessionGrant): SessionPaymentProof {
  return {
    payer: grant.payer,
    settleRef: grant.settleRef,
    idempotencyKey: grant.idempotencyKey,
    grantId: grant.grantId,
  };
}

export type SessionPaymentGate = {
  /**
   * Unpaid → 402; paid → verify only (no on-chain settle).
   * Prefer {@link settleVerifiedPayment} after a successful registry hop.
   */
  verifyOpeningPayment(input: {
    request: Request;
    row: PaidRouteRow;
    requestId: string;
    /** Allowlisted tools/call name, when the body parsed. */
    toolName?: string | null;
  }): Promise<Response | VerifiedSessionPayment>;
  /** Settle a previously verified opening payment → `tx:{hash}` proof. */
  settleVerifiedPayment(input: {
    verified: VerifiedSessionPayment;
    row: PaidRouteRow;
    requestId: string;
  }): Promise<Response | SessionPaymentProof>;
  /**
   * Legacy verify+settle in one step (tests / challenge-only mocks).
   * Production opening path uses verify → registry → settle.
   */
  requirePayment(input: {
    request: Request;
    row: PaidRouteRow;
    requestId: string;
  }): Promise<Response | SessionPaymentProof>;
};

export type SessionHandlerDeps = {
  rows: readonly PaidRouteRow[];
  store: SessionStore;
  forwarder: UpstreamForwarder;
  /** Factory so mcp vs agent use the correct Keycloak client. */
  idpFor: (kind: PaidRouteKind, scope: string) => KeycloakClientCredentials;
  paymentGate: SessionPaymentGate;
  /** Binding X402_SESSION_SIGNING_KEY — still required (fail closed when missing). */
  sessionSigningKey: string;
  freeRateLimitPerMinute?: number;
  nowMs?: () => number;
  /**
   * When false, free MCP methods (`initialize`, `tools/list`, `ping`,
   * `notifications/initialized`) are answered locally — no Keycloak mint
   * and no registry forward (TA-303). Default true for tests / a fully
   * armed sale that still forwards discovery. Overlay (`index.ts`
   * `allowFreeForward: !enableBtcInsights`) sets false so enabling the
   * price row does not open an unauthenticated registry proxy.
   */
  allowFreeForward?: boolean;
  /**
   * When true, unpaid btc-insights tools/call whose Accept includes
   * `text/event-stream` uses HTTP 200 for the payment tool result.
   * Default false. Explicit `X-X402-MCP-Result: 200` / `?challenge=mcp`
   * opt-in does not read this flag. A payment header still forces 402.
   */
  mcpEventStreamChallengeReturns200?: boolean;
  /** Optional Autopilot entitlement report hook after per-call settle. */
  onGrantCreated?: (input: {
    settleRef: string;
    payer: string;
    slug: string;
    kind: PaidRouteKind;
    price: string;
    /** Payment idempotency key (not a Layer B JWT jti). */
    jti: string;
  }) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * Residual: settle/grant existed but MCP result was not delivered.
   * Prefer verify→registry→settle so this is rare.
   */
  onPaidUndelivered?: (input: {
    settleRef: string;
    payer: string;
    slug: string;
    kind: PaidRouteKind;
    price: string;
    requestId: string;
    reason: string;
  }) => Promise<void>;
  /**
   * Schedule background work (Worker `ctx.waitUntil`). Used for N-1 orphan
   * reservation release after a ledger stall that may have committed.
   */
  scheduleBackground?: (work: Promise<unknown>) => void;
};

/**
 * Per-caller free-method timestamps keyed by CF-Connecting-IP (or a shared
 * `unknown` bucket). Cap bounds isolate memory under rotating-IP abuse.
 */
const freeWindowsByCaller = new Map<string, number[]>();
const FREE_CALLER_MAP_CAP = 10_000;

/**
 * Failed IdP remint timestamps keyed by Layer B jti. Caps Keycloak hammering
 * during an outage without consuming buyer session call/rate units
 * (AppSec #87 Lead 1).
 */
const idpRemintFailWindowsByJti = new Map<string, number[]>();
const idpRemintGlobalStamps: number[] = [];
const IDP_REMINT_JTI_MAP_CAP = 10_000;
const IDP_REMINT_WINDOW_MS = 60_000;
/** Isolate-wide remint reserve cap (AppSec #87 residual: not only per-jti). */
const IDP_REMINT_GLOBAL_CAP = 32;

export function createDefaultSessionStore(): SessionStore {
  return new InMemorySessionStore();
}

/**
 * Identify the free-method rate-limit bucket. Prefer edge-trusted
 * CF-Connecting-IP. Never key on CF-Ray (unique per request → free limit
 * never applies). Missing IP shares one strict `unknown` bucket so
 * local/mock and header-stripped traffic still hit the free rate limit.
 */
export function freeMethodCallerKey(request: Request): string {
  const ip = request.headers.get("CF-Connecting-IP")?.trim();
  if (ip) {
    return `ip:${ip.toLowerCase()}`;
  }
  return "unknown";
}

function parseKindSlug(
  pathname: string,
): { kind: PaidRouteKind; slug: string } | null {
  const match = /^\/v1\/paid\/(mcp|agent)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(
    pathname,
  );
  if (!match) {
    return null;
  }
  return {
    kind: match[1].toLowerCase() as PaidRouteKind,
    slug: match[2].toLowerCase(),
  };
}

export function matchPaidSessionPath(
  pathname: string,
): { kind: PaidRouteKind; slug: string } | null {
  return parseKindSlug(pathname);
}

type SessionChallengeReason =
  | "session_expired"
  | "session_invalid"
  | "session_call_cap_reached"
  | "payment_already_used";

type SessionCredentialError =
  "session_unknown" | "session_revoked" | "session_price_mismatch";

type IncrementFailureReason =
  "missing" | "expired" | "revoked" | "cap" | "rate";

type SessionMetering = {
  callsRemaining: number;
  expiresAtMs: number;
};

function challenge402(
  row: PaidRouteRow,
  requestId: string,
  reason?: SessionChallengeReason,
): Response {
  const body: Record<string, unknown> = {
    error: "payment_required",
    accepts: {
      scheme: "exact",
      network: row.network,
      price: row.price,
      resource: `/v1/paid/${row.kind}/${row.slug}`,
      description: paidRouteSessionDescription(row),
    },
  };
  if (reason) {
    body.reason = reason;
  }
  return jsonResponse(body, 402, requestId);
}

function isoFromUnixSeconds(expSec: number): string {
  return new Date(expSec * 1000).toISOString();
}

function isoFromMs(ms: number): string {
  return new Date(ms).toISOString();
}

function sessionCredentialResponse(
  error: SessionCredentialError,
  status: 401 | 409,
  requestId: string,
  expiresAtIso: string,
): Response {
  return jsonResponse(
    {
      error,
      calls_remaining: 0,
      expires_at: expiresAtIso,
    },
    status,
    requestId,
  );
}

function jwtFailureChallengeReason(reason: string): SessionChallengeReason {
  return reason === "layer_b_expired" ? "session_expired" : "session_invalid";
}

function isCallCapExhausted(grant: SessionGrant): boolean {
  return grant.callCount >= grant.callCap;
}

function hasOpeningPaymentProof(request: Request): boolean {
  if (extractPaymentSignature(request)) {
    return true;
  }
  const mock = request.headers.get("X-Mock-Payment")?.trim();
  return Boolean(mock);
}

function rateLimitRetryAfterSeconds(
  grant: SessionGrant,
  nowMs: number,
): number {
  const windowStart = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = grant.recentCallAtMs.filter((t) => t >= windowStart);
  if (recent.length === 0) {
    return 1;
  }
  let oldest = recent[0]!;
  for (const stamp of recent) {
    if (stamp < oldest) {
      oldest = stamp;
    }
  }
  return Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
}

function sessionRateLimitedResponse(
  requestId: string,
  grant: SessionGrant,
  nowMs: number,
): Response {
  return jsonResponse({ error: "session_rate_limited" }, 429, requestId, {
    "Retry-After": String(rateLimitRetryAfterSeconds(grant, nowMs)),
  });
}

function incrementFailureResponse(
  reason: IncrementFailureReason,
  row: PaidRouteRow,
  requestId: string,
  nowMs: number,
  grant: SessionGrant | null,
  tokenExpSec?: number,
): Response {
  const expiresAtIso =
    typeof tokenExpSec === "number"
      ? isoFromUnixSeconds(tokenExpSec)
      : grant
        ? isoFromMs(grant.expiresAtMs)
        : isoFromMs(nowMs);
  switch (reason) {
    case "missing":
      return sessionCredentialResponse(
        "session_unknown",
        401,
        requestId,
        expiresAtIso,
      );
    case "expired":
      return challenge402(row, requestId, "session_expired");
    case "revoked":
      return sessionCredentialResponse(
        "session_revoked",
        401,
        requestId,
        expiresAtIso,
      );
    case "cap":
      return challenge402(row, requestId, "session_call_cap_reached");
    case "rate":
      if (!grant) {
        return jsonResponse({ error: "session_rate_limited" }, 429, requestId, {
          "Retry-After": "60",
        });
      }
      return sessionRateLimitedResponse(requestId, grant, nowMs);
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

function sessionMeteringFromGrant(grant: SessionGrant): SessionMetering {
  return {
    callsRemaining: Math.max(0, grant.callCap - grant.callCount),
    expiresAtMs: grant.expiresAtMs,
  };
}

function replayedGrantBlocksNewSession(
  grant: SessionGrant,
  nowMs: number,
  row: PaidRouteRow,
  requestId: string,
): Response | null {
  if (grant.revoked) {
    return sessionCredentialResponse(
      "session_revoked",
      401,
      requestId,
      isoFromMs(grant.expiresAtMs),
    );
  }
  if (grant.price !== row.price) {
    return sessionCredentialResponse(
      "session_price_mismatch",
      409,
      requestId,
      isoFromMs(grant.expiresAtMs),
    );
  }
  if (nowMs >= grant.expiresAtMs) {
    return challenge402(row, requestId, "session_expired");
  }
  if (isCallCapExhausted(grant)) {
    return challenge402(row, requestId, "session_call_cap_reached");
  }
  return null;
}

/**
 * True when the buyer presented a payment signature or X-Mock-Payment.
 * Session tokens are not credentials on the per-call path. Unpaid probes
 * skip JSON-RPC body validation and challenge 402 first.
 */
function isPaidOrAuthenticatedRequest(request: Request): boolean {
  return hasOpeningPaymentProof(request);
}

function evictStaleFreeWindows(startMs: number): void {
  for (const [key, stamps] of freeWindowsByCaller) {
    while (stamps.length > 0 && stamps[0]! < startMs) {
      stamps.shift();
    }
    if (stamps.length === 0) {
      freeWindowsByCaller.delete(key);
    }
  }
}

function allowFreeRate(
  callerKey: string,
  limit: number,
  nowMs: number,
): boolean {
  const start = nowMs - 60_000;
  // Drop idle buckets every free check so rotating IPs cannot retain empty
  // Map entries past the 60s window (bounded further by FREE_CALLER_MAP_CAP).
  evictStaleFreeWindows(start);

  let window = freeWindowsByCaller.get(callerKey);
  if (!window) {
    if (freeWindowsByCaller.size >= FREE_CALLER_MAP_CAP) {
      // Drop oldest insertion-order keys until under cap (isolate memory).
      const overflow = freeWindowsByCaller.size - FREE_CALLER_MAP_CAP + 1;
      let dropped = 0;
      for (const key of freeWindowsByCaller.keys()) {
        if (dropped >= overflow) {
          break;
        }
        freeWindowsByCaller.delete(key);
        dropped += 1;
      }
    }
    window = [];
    freeWindowsByCaller.set(callerKey, window);
  }
  if (window.length >= limit) {
    return false;
  }
  window.push(nowMs);
  return true;
}

export function resetFreeRateWindowForTests(): void {
  freeWindowsByCaller.clear();
}

/** Test helper: number of live free-rate caller buckets. */
export function freeCallerWindowCountForTests(): number {
  return freeWindowsByCaller.size;
}

/**
 * Shared outcome for isolate-local paid hop coalesce (verify→registry→settle).
 * Waiters rebuild error Responses from structured bodies (Response bodies are
 * single-consume). Settled outcomes yield 402 payment_already_used for waiters
 * (not a shared success body).
 */
type OpeningHopSharedOutcome =
  | { kind: "settled"; proof: SessionPaymentProof }
  | { kind: "error"; status: number; body: Record<string, unknown> };

/**
 * Isolate-local in-flight paid hops keyed by verified payment cacheKey.
 * Serializes concurrent identical payments so only one registry tools/call
 * runs before settle. Entry stays until the leader finishes delivery (or the
 * hop fails). After settle, waiters get 402 payment_already_used.
 */
const inflightOpeningHopsByKey = new Map<
  string,
  Promise<OpeningHopSharedOutcome>
>();

/**
 * Isolate-local set of settleCacheKeys already settled on this isolate.
 * Durable `store.getByIdempotency` / `store.put` remain authoritative across
 * isolates; this set only short-circuits same-isolate replays.
 */
const consumedPaymentKeys = new Set<string>();
const CONSUMED_PAYMENT_KEYS_CAP = 2048;

function paymentAlreadyUsed(cacheKey: string): boolean {
  return consumedPaymentKeys.has(cacheKey);
}

function markPaymentUsed(cacheKey: string): void {
  if (consumedPaymentKeys.has(cacheKey)) {
    return;
  }
  while (consumedPaymentKeys.size >= CONSUMED_PAYMENT_KEYS_CAP) {
    const oldest = consumedPaymentKeys.values().next().value;
    if (oldest === undefined) {
      break;
    }
    consumedPaymentKeys.delete(oldest);
  }
  consumedPaymentKeys.add(cacheKey);
}

/**
 * Persist a spent paydigest so other isolates refuse the same Exact proof.
 * No session JWT is issued; callCap=1 marks the payment as single-use.
 */
async function persistSpentPayment(input: {
  store: SessionStore;
  verified: { payer: string; idempotencyKey: string };
  proof: {
    settleRef: string;
    payer: string;
    idempotencyKey: string;
    grantId?: string;
  };
  row: PaidRouteRow;
  nowMs: number;
}): Promise<void> {
  const grantId =
    input.proof.grantId?.trim() ||
    input.proof.settleRef.trim() ||
    input.verified.idempotencyKey;
  await input.store.put({
    jti: crypto.randomUUID(),
    token: "",
    settleRef: input.proof.settleRef,
    payer: input.proof.payer,
    slug: input.row.slug,
    kind: input.row.kind,
    price: input.row.price,
    idempotencyKey: input.verified.idempotencyKey,
    // Keep the idempotency index past payment expiry (expired rows still
    // block remint via getByIdempotency).
    expiresAtMs:
      input.nowMs + Math.max(1, input.row.sessionWindowSeconds) * 1000,
    callCap: 1,
    rateLimit: Math.max(1, input.row.sessionRateLimit),
    grantId,
  });
}

/** Test-only: clear opening-hop coalesce memo and consumed payment keys. */
export function resetOpeningHopInflightForTests(): void {
  inflightOpeningHopsByKey.clear();
  consumedPaymentKeys.clear();
}

/** Test-only: whether an opening coalesce entry is still held. */
export function openingHopInflightHasForTests(cacheKey: string): boolean {
  return inflightOpeningHopsByKey.has(cacheKey);
}

function responseFromOpeningHopOutcome(
  outcome: OpeningHopSharedOutcome,
  requestId: string,
): Response | SessionPaymentProof {
  switch (outcome.kind) {
    case "settled":
      return outcome.proof;
    case "error":
      return jsonResponse(outcome.body, outcome.status, requestId);
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

type IdpRemintSlot = {
  jti: string;
  atMs: number;
  /** Set only after attachIdpRemintGlobalSlot succeeds (B1). */
  globalAttached: boolean;
};

function evictStaleIdpRemintWindows(cutoffMs: number): void {
  while (
    idpRemintGlobalStamps.length > 0 &&
    idpRemintGlobalStamps[0]! < cutoffMs
  ) {
    idpRemintGlobalStamps.shift();
  }
  for (const [jti, stamps] of idpRemintFailWindowsByJti) {
    while (stamps.length > 0 && stamps[0]! < cutoffMs) {
      stamps.shift();
    }
    if (stamps.length === 0) {
      idpRemintFailWindowsByJti.delete(jti);
    }
  }
}

function idpRemintWindowFor(jti: string): number[] {
  let window = idpRemintFailWindowsByJti.get(jti);
  if (!window) {
    if (idpRemintFailWindowsByJti.size >= IDP_REMINT_JTI_MAP_CAP) {
      const overflow =
        idpRemintFailWindowsByJti.size - IDP_REMINT_JTI_MAP_CAP + 1;
      let dropped = 0;
      for (const key of idpRemintFailWindowsByJti.keys()) {
        if (dropped >= overflow) {
          break;
        }
        idpRemintFailWindowsByJti.delete(key);
        dropped += 1;
      }
    }
    window = [];
    idpRemintFailWindowsByJti.set(jti, window);
  }
  return window;
}

/**
 * Synchronously reserve **per-jti** remint capacity before buyer increment /
 * IdP await (Copilot #87 concurrency). Does **not** take the isolate-wide
 * global stamp — AppSec #87 B1: uncharged 402 waits must not starve other
 * tenants via the shared 32/60s cap. Call `attachIdpRemintGlobalSlot` only
 * after `store.increment` succeeds. Slot stays on IdP failure /
 * forceRefresh-miss; release on clean success.
 */
function tryReserveIdpRemintSlot(
  jti: string,
  limit: number,
  nowMs: number,
): IdpRemintSlot | null {
  const start = nowMs - IDP_REMINT_WINDOW_MS;
  evictStaleIdpRemintWindows(start);
  const window = idpRemintWindowFor(jti);
  if (window.length >= limit) {
    return null;
  }
  window.push(nowMs);
  return { jti, atMs: nowMs, globalAttached: false };
}

/**
 * Attach isolate-wide remint capacity after a successful buyer increment.
 * Returns false when the global window is full (caller refunds the unit).
 */
function attachIdpRemintGlobalSlot(
  slot: IdpRemintSlot,
  nowMs: number,
): boolean {
  const start = nowMs - IDP_REMINT_WINDOW_MS;
  evictStaleIdpRemintWindows(start);
  if (idpRemintGlobalStamps.length >= IDP_REMINT_GLOBAL_CAP) {
    return false;
  }
  idpRemintGlobalStamps.push(slot.atMs);
  slot.globalAttached = true;
  return true;
}

/** Drop a reserved slot after a clean IdP success (no remint failure). */
function releaseIdpRemintSlot(slot: IdpRemintSlot): void {
  const window = idpRemintFailWindowsByJti.get(slot.jti);
  if (window) {
    const idx = window.indexOf(slot.atMs);
    if (idx >= 0) {
      window.splice(idx, 1);
    }
    if (window.length === 0) {
      idpRemintFailWindowsByJti.delete(slot.jti);
    }
  }
  // Only drop a global stamp we actually attached — never splice a peer's
  // same-millisecond stamp after a failed attach (AppSec B1).
  if (slot.globalAttached) {
    const gIdx = idpRemintGlobalStamps.indexOf(slot.atMs);
    if (gIdx >= 0) {
      idpRemintGlobalStamps.splice(gIdx, 1);
    }
    slot.globalAttached = false;
  }
}

export function resetIdpRemintRateWindowForTests(): void {
  idpRemintFailWindowsByJti.clear();
  idpRemintGlobalStamps.length = 0;
}

/** Test helper: isolate-wide remint stamps. */
export function idpRemintGlobalCountForTests(): number {
  return idpRemintGlobalStamps.length;
}

/** Test helper: isolate-wide remint reserve ceiling. */
export function idpRemintGlobalCapForTests(): number {
  return IDP_REMINT_GLOBAL_CAP;
}

/** Test helper: reserved/failure stamps recorded for a jti. */
export function idpRemintFailureCountForTests(jti: string): number {
  return idpRemintFailWindowsByJti.get(jti)?.length ?? 0;
}

function remintRateLimitedResponse(
  requestId: string,
  sessionToken?: string,
  paymentResponseHeader?: string,
): Response {
  return withHeaders(
    jsonResponse({ error: "idp_remint_rate_limited" }, 429, requestId),
    requestId,
    sessionToken,
    paymentResponseHeader,
  );
}

const REQUEST_ID_HEADER = "X-Request-ID";

/**
 * Attach request id, optional Layer B session token, and optional x402
 * ``PAYMENT-RESPONSE`` (authoritative settle proof for buyers).
 *
 * ``PAYMENT-RESPONSE`` is only attached on settle/grant-opening payment hops
 * (not session-token reuse). Session responses are never shared-cacheable.
 */
function withHeaders(
  response: Response,
  requestId: string,
  sessionToken?: string,
  paymentResponseHeader?: string,
  metering?: SessionMetering,
): Response {
  const headers = sanitizeUpstreamResponseHeaders(response.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  // Paid-session responses must stay private; no-store matches jsonResponse.
  headers.set("Cache-Control", "private, no-store");
  if (sessionToken) {
    headers.set(SESSION_TOKEN_HEADER, sessionToken);
  }
  if (paymentResponseHeader) {
    headers.set(PAYMENT_RESPONSE_HEADER, paymentResponseHeader);
  }
  if (metering && response.status < 400) {
    headers.set(
      SESSION_CALLS_REMAINING_HEADER,
      String(metering.callsRemaining),
    );
    headers.set(SESSION_EXPIRES_AT_HEADER, isoFromMs(metering.expiresAtMs));
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const STREAM_REJECT_STAGE = "upstream_sse_policy";

function logPostGrantStreamReject(
  requestId: string,
  reason: SseCoerceReason,
  contentType: string,
  sessionIssued: boolean,
): void {
  console.warn(
    `[x402-session] event=upstream_stream_reject request_id=${requestId} upstream_stage=${STREAM_REJECT_STAGE} content_type=${contentType.split(";", 1)[0]?.trim() || "unknown"} reason=${reason} session_issued=${sessionIssued ? "true" : "false"}`,
  );
}

function streamingRejectResponse(
  requestId: string,
  reason: SseCoerceReason,
  contentType: string,
  sessionToken?: string,
  paymentResponseHeader?: string,
): Response {
  logPostGrantStreamReject(
    requestId,
    reason,
    contentType,
    Boolean(sessionToken),
  );
  const body: Record<string, unknown> = {
    error: "upstream_error",
    upstream_stage: STREAM_REJECT_STAGE,
    reason,
  };
  if (sessionToken) {
    body.session_issued = true;
  }
  return markWorkerAuthoredUpstreamError(
    withHeaders(
      jsonResponse(body, 502, requestId),
      requestId,
      sessionToken,
      paymentResponseHeader,
    ),
  );
}

/**
 * Pass JSON (and other non-streaming) upstream bodies through. Dual Accept on
 * the registry hop can still yield SSE — coerce a single JSON-RPC SSE/NDJSON
 * event for JSON-only clients; fail closed on multi-event streams.
 */
async function passUpstreamOrRejectStream(
  upstream: Response,
  requestId: string,
  sessionToken?: string,
  paymentResponseHeader?: string,
): Promise<Response> {
  const disposition = await disposeStreamingUpstream(upstream);
  switch (disposition.kind) {
    case "passthrough":
      return withHeaders(
        disposition.response,
        requestId,
        sessionToken,
        paymentResponseHeader,
      );
    case "json":
      return withHeaders(
        disposition.response,
        requestId,
        sessionToken,
        paymentResponseHeader,
      );
    case "reject":
      return streamingRejectResponse(
        requestId,
        disposition.reason,
        disposition.contentType,
        sessionToken,
        paymentResponseHeader,
      );
    default: {
      const _exhaustive: never = disposition;
      throw new Error(`unexpected stream disposition: ${String(_exhaustive)}`);
    }
  }
}

/** Server-generated reconcile id — never reuse client requestId (PR #83 N-3). */
function newReservationId(): string {
  return crypto.randomUUID();
}

/** Fixed-string refund telemetry only — never log err.message / remote detail. */
function warnSessionRefund(event: string): void {
  console.warn(`[x402-session] ${event}`);
}

/**
 * Best-effort refund of a reserved call unit after a pre-send failure.
 * N-2: log + one retry by stamp before giving up (avoid silent orphans).
 */
async function releaseReservedCall(
  store: SessionStore,
  jti: string,
  reservedAtMs?: number,
  reservationId?: string,
): Promise<void> {
  try {
    await store.release(jti, reservedAtMs, reservationId);
  } catch {
    warnSessionRefund("release_failed_retrying");
    try {
      await store.release(jti, reservedAtMs, reservationId);
    } catch {
      warnSessionRefund("release_retry_failed_overcount");
    }
  }
}

/** N-1: refund by open reconcile id when stamp was never observed. */
async function releaseReservedCallById(
  store: SessionStore,
  jti: string,
  reservationId: string,
): Promise<void> {
  await releaseReservedCall(store, jti, undefined, reservationId);
}

async function clearKeptReservation(
  store: SessionStore,
  jti: string,
  reservationId: string,
): Promise<void> {
  try {
    await store.clearReservation(jti, reservationId);
  } catch {
    warnSessionRefund("clear_reservation_failed_retrying");
    try {
      await store.clearReservation(jti, reservationId);
    } catch {
      warnSessionRefund("clear_reservation_retry_failed");
    }
  }
}

/**
 * N-1: schedule orphan release via waitUntil when available; otherwise await
 * so the Worker request cannot finish before the refund RPC completes.
 */
async function scheduleOrphanRelease(
  deps: SessionHandlerDeps,
  jti: string,
  reservationId: string,
): Promise<void> {
  const work = releaseReservedCallById(deps.store, jti, reservationId);
  if (deps.scheduleBackground) {
    try {
      deps.scheduleBackground(work);
      return;
    } catch {
      // Fall through to awaited release when waitUntil wiring throws.
    }
  }
  await work;
}

/**
 * After a reserved forward: keep the unit once the paid hop was dispatched
 * (Lead 2). Otherwise release on ≥400 / streaming. Non-streaming 2xx always
 * keeps the reservation (including JSON-RPC tool errors as HTTP 200).
 * N-3: clear open reconcile id whenever the unit is kept.
 */
/** Client-visible fields on Worker-authored paid error bodies (AppSec L2). */
const WORKER_AUTHORED_ERROR_FIELDS = [
  "error",
  "upstream_stage",
  "reason",
] as const;

/**
 * Registry authz deny after (or instead of) settle — not a bad gateway.
 * Prefer 424 Failed Dependency with stable `registry_forbidden`.
 */
function registryForbiddenResponse(
  requestId: string,
  options?: {
    sessionToken?: string;
    paymentResponseHeader?: string;
    toolName?: string | null;
    settleRef?: string | null;
    stage?: string;
  },
): Response {
  const stage = options?.stage ?? "registry_tools_call";
  const tool = options?.toolName?.trim() || "-";
  const tx = options?.settleRef?.toLowerCase().startsWith("tx:")
    ? options.settleRef.slice(3)
    : "-";
  console.warn(
    `[x402-session] event=registry_forbidden request_id=${requestId} upstream_stage=${stage} upstream_status=403 tool=${tool} tx=${tx} session_issued=${options?.sessionToken ? "true" : "false"}`,
  );
  const body: Record<string, unknown> = {
    error: "registry_forbidden",
    upstream_stage: stage,
    reason: "registry_forbidden",
  };
  if (options?.sessionToken) {
    body.session_issued = true;
  }
  return withHeaders(
    jsonResponse(body, 424, requestId),
    requestId,
    options?.sessionToken,
    options?.paymentResponseHeader,
  );
}

/**
 * Keep Worker-authored JSON error bodies (prime / registry unavailable) so
 * clients see allowlisted upstream_stage + reason, while attaching
 * session_issued. Never pass through registry/upstream payloads or extra keys.
 */
async function withSessionOnWorkerAuthoredError(
  upstream: Response,
  requestId: string,
  sessionToken: string,
  paymentResponseHeader?: string,
): Promise<Response> {
  const body: Record<string, unknown> = { error: "upstream_error" };
  try {
    const parsed: unknown = await upstream.clone().json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const source = parsed as Record<string, unknown>;
      for (const key of WORKER_AUTHORED_ERROR_FIELDS) {
        const value = source[key];
        if (typeof value === "string" && value.length > 0) {
          body[key] = value;
        }
      }
    }
  } catch {
    // Keep default upstream_error when body is non-JSON.
  }
  const contentType =
    upstream.headers.get("content-type")?.split(";", 1)[0]?.trim() || "unknown";
  const stage =
    typeof body.upstream_stage === "string"
      ? body.upstream_stage
      : "upstream_error";
  const reason =
    typeof body.reason === "string" ? body.reason : "worker_authored";
  const status =
    body.error === "registry_forbidden" || upstream.status === 424 ? 424 : 502;
  console.warn(
    `[x402-session] event=${status === 424 ? "registry_forbidden" : "post_grant_5xx"} request_id=${requestId} upstream_stage=${stage} content_type=${contentType} reason=${reason} session_issued=true`,
  );
  cancelUpstreamBody(upstream);
  body.session_issued = true;
  return withHeaders(
    jsonResponse(body, status, requestId),
    requestId,
    sessionToken,
    paymentResponseHeader,
  );
}

const MAX_TOOL_ERROR_PREVIEW_BYTES = 262_144;

function unknownToolJsonRpc(
  id: unknown,
  label: string,
): Record<string, unknown> {
  return invalidParamsBody(id, {
    fields: ["name"],
    message: label === "invalid" ? "Unknown tool" : `Unknown tool ${label}`,
  });
}

function toolNameLabel(name: string): string {
  if (name.length === 0 || name.length > 64 || !/^[A-Za-z0-9_-]+$/.test(name)) {
    return "invalid";
  }
  return name;
}

function toolArgumentsFromBody(body: Record<string, unknown>): unknown {
  const params = body.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return undefined;
  }
  return (params as Record<string, unknown>).arguments;
}

async function readCappedText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      if (!next.value) {
        continue;
      }
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  } catch {
    try {
      await reader.cancel();
    } catch {
      // Already closed.
    }
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Clone and parse a dispatched tools/call body so the original stays readable
 * for settle or the client. Over-cap, unreadable, or non-JSON-RPC bodies
 * return null and stay charged.
 */
async function previewJsonRpcPayload(
  upstream: Response,
): Promise<Record<string, unknown> | null> {
  const declared = upstream.headers.get("content-length");
  if (declared) {
    const size = Number(declared);
    if (Number.isFinite(size) && size > MAX_TOOL_ERROR_PREVIEW_BYTES) {
      return null;
    }
  }
  let clone: Response;
  try {
    clone = upstream.clone();
  } catch {
    return null;
  }
  const text = await readCappedText(clone, MAX_TOOL_ERROR_PREVIEW_BYTES);
  if (text === null) {
    return null;
  }
  const contentType = (clone.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    const coerced = coerceSingleEventSseToJsonRpc(text);
    return coerced.ok ? coerced.payload : null;
  }
  if (contentType.includes("application/x-ndjson")) {
    const lines = text
      .split(/\r?\n/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (lines.length !== 1) {
      return null;
    }
    return jsonRpcObject(lines[0]!);
  }
  return jsonRpcObject(text);
}

function jsonRpcObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Record one opening-path uncharged failure when the paydigest is still
 * under the cap. False means charge (missing store methods, cap reached,
 * or ledger error).
 */
async function claimOpeningUnchargedFailure(
  store: SessionStore,
  idempotencyKey: string,
): Promise<boolean> {
  if (!store.claimUnchargedFailure) {
    return false;
  }
  try {
    return await store.claimUnchargedFailure(
      idempotencyKey,
      unchargedFailureCap(),
    );
  } catch {
    return false;
  }
}

async function finishReservedPaidUpstream(
  store: SessionStore,
  jti: string,
  reservedAtMs: number,
  reservationId: string,
  upstream: Response,
  requestId: string,
  sessionToken: string | undefined,
  upstreamError: Response,
  paymentResponseHeader?: string,
  undelivered?: {
    settleRef: string;
    payer: string;
    slug: string;
    kind: PaidRouteKind;
    price: string;
    onPaidUndelivered?: SessionHandlerDeps["onPaidUndelivered"];
    toolName?: string | null;
  },
  metering?: SessionMetering,
): Promise<Response> {
  const hopSent = wasPaidHopDispatched(upstream);
  if (upstream.status >= 400) {
    if (!hopSent) {
      await releaseReservedCall(store, jti, reservedAtMs, reservationId);
    } else {
      await clearKeptReservation(store, jti, reservationId);
    }
    if (sessionToken && isWorkerAuthoredUpstreamError(upstream)) {
      return withSessionOnWorkerAuthoredError(
        upstream,
        requestId,
        sessionToken,
        paymentResponseHeader,
      );
    }
    if (sessionToken && (upstream.status === 403 || upstream.status === 401)) {
      if (undelivered?.onPaidUndelivered) {
        const tx = undelivered.settleRef;
        console.warn(
          `[x402-session] event=paid_undelivered request_id=${requestId} reason=registry_forbidden tool=${undelivered.toolName ?? "-"} tx=${tx.startsWith("tx:") ? tx.slice(3) : "-"}`,
        );
        try {
          await undelivered.onPaidUndelivered({
            settleRef: undelivered.settleRef,
            payer: undelivered.payer,
            slug: undelivered.slug,
            kind: undelivered.kind,
            price: undelivered.price,
            requestId,
            reason: "registry_forbidden",
          });
        } catch {
          // Best-effort ledger only.
        }
      }
      return registryForbiddenResponse(requestId, {
        sessionToken,
        paymentResponseHeader,
        toolName: undelivered?.toolName,
        settleRef: undelivered?.settleRef,
        stage: "registry_tools_call",
      });
    }
    if (sessionToken) {
      console.warn(
        `[x402-session] event=post_grant_5xx request_id=${requestId} upstream_stage=upstream_error content_type=${(upstream.headers.get("content-type") || "unknown").split(";", 1)[0]?.trim() || "unknown"} reason=paid_upstream_status_${upstream.status} session_issued=true`,
      );
    }
    return upstreamError;
  }

  let meteringOut = metering;
  let keepUnit = true;
  if (hopSent && !chargeAnyDispatchedCall()) {
    const payload = await previewJsonRpcPayload(upstream);
    const category = payload ? refundableToolErrorCategory(payload) : null;
    if (category && store.refundCallKeepStamp) {
      try {
        const refunded = await store.refundCallKeepStamp(
          jti,
          reservedAtMs,
          reservationId,
          unchargedFailureCap(),
        );
        if (refunded.ok) {
          keepUnit = false;
          meteringOut = sessionMeteringFromGrant(refunded.grant);
          console.warn(
            `[x402-session] event=uncharged_tool_error request_id=${requestId} category=${category} session_issued=${sessionToken ? "true" : "false"}`,
          );
        }
      } catch {
        keepUnit = true;
      }
    }
  }

  const disposition = await disposeStreamingUpstream(upstream);
  switch (disposition.kind) {
    case "passthrough":
      if (keepUnit) {
        await clearKeptReservation(store, jti, reservationId);
      }
      return withHeaders(
        disposition.response,
        requestId,
        sessionToken,
        paymentResponseHeader,
        meteringOut,
      );
    case "json":
      if (keepUnit) {
        await clearKeptReservation(store, jti, reservationId);
      }
      return withHeaders(
        disposition.response,
        requestId,
        sessionToken,
        paymentResponseHeader,
        meteringOut,
      );
    case "reject": {
      // Multi-event / invalid stream after a dispatched hop — keep the unit
      // unless a refundable JSON-RPC error was already released above.
      if (!hopSent) {
        await releaseReservedCall(store, jti, reservedAtMs, reservationId);
      } else if (keepUnit) {
        await clearKeptReservation(store, jti, reservationId);
      }
      return streamingRejectResponse(
        requestId,
        disposition.reason,
        disposition.contentType,
        sessionToken,
        paymentResponseHeader,
      );
    }
    default: {
      const _exhaustive: never = disposition;
      throw new Error(`unexpected stream disposition: ${String(_exhaustive)}`);
    }
  }
}

function paidUpstreamErrorResponse(
  requestId: string,
  sessionToken?: string,
  options?: { log?: boolean; paymentResponseHeader?: string },
): Response {
  const body: Record<string, unknown> = { error: "upstream_error" };
  if (sessionToken) {
    body.session_issued = true;
  }
  // Call sites pass this as a fallback arg; only log when the response is used.
  if (options?.log && sessionToken) {
    console.warn(
      `[x402-session] event=post_grant_5xx request_id=${requestId} upstream_stage=upstream_error content_type=application/json reason=paid_upstream_error session_issued=true`,
    );
  }
  return withHeaders(
    jsonResponse(body, 502, requestId),
    requestId,
    sessionToken,
    options?.paymentResponseHeader,
  );
}

/** Build + log a post-grant generic upstream_error (used paths only). */
function paidUpstreamErrorResponseLogged(
  requestId: string,
  sessionToken?: string,
  paymentResponseHeader?: string,
): Response {
  return paidUpstreamErrorResponse(requestId, sessionToken, {
    log: true,
    paymentResponseHeader,
  });
}

function unpaidProbeLogToken(value: string, max: number): string {
  const cleaned = value.replace(/[^A-Za-z0-9_./:-]/g, "_").slice(0, max);
  return cleaned.length > 0 ? cleaned : "-";
}

/**
 * Per-isolate cap on unpaid probe logs. Expected 402s and other statuses
 * have separate budgets so a 402 flood cannot hide a 400. Each Worker
 * isolate counts on its own. Dropped lines are silent.
 */
const UNPAID_PROBE_LOG_WINDOW_MS = 60_000;
const UNPAID_PROBE_LOG_402_BUDGET = 4;
const UNPAID_PROBE_LOG_OTHER_BUDGET = 8;
let unpaidProbeLogWindowStart = 0;
let unpaidProbeLog402 = 0;
let unpaidProbeLogOther = 0;

export function resetUnpaidProbeLogBudgetForTests(): void {
  unpaidProbeLogWindowStart = 0;
  unpaidProbeLog402 = 0;
  unpaidProbeLogOther = 0;
}

function allowUnpaidProbeLog(status: number, nowMs: number): boolean {
  if (
    unpaidProbeLogWindowStart === 0 ||
    nowMs - unpaidProbeLogWindowStart >= UNPAID_PROBE_LOG_WINDOW_MS
  ) {
    unpaidProbeLogWindowStart = nowMs;
    unpaidProbeLog402 = 0;
    unpaidProbeLogOther = 0;
  }
  if (status === 402) {
    if (unpaidProbeLog402 >= UNPAID_PROBE_LOG_402_BUDGET) {
      return false;
    }
    unpaidProbeLog402 += 1;
    return true;
  }
  if (unpaidProbeLogOther >= UNPAID_PROBE_LOG_OTHER_BUDGET) {
    return false;
  }
  unpaidProbeLogOther += 1;
  return true;
}

/**
 * One line for an unpaid btc-insights probe. Method, path, status, and a
 * short reason token. No body, header, query, or payment material.
 * Expected 402s are capped at 4 per minute per isolate; other statuses at 8.
 */
function logUnpaidBtcInsightsProbe(
  request: Request,
  status: number,
  reason: string,
  rpcMethod?: string,
): void {
  if (!allowUnpaidProbeLog(status, Date.now())) {
    return;
  }
  const path = new URL(request.url).pathname;
  const rpc =
    rpcMethod && rpcMethod.length > 0
      ? ` rpc=${unpaidProbeLogToken(rpcMethod, 64)}`
      : "";
  console.info(
    `[x402-session] event=unpaid_probe method=${unpaidProbeLogToken(request.method, 16)} path=${unpaidProbeLogToken(path, 80)} status=${status} reason=${unpaidProbeLogToken(reason, 80)}${rpc}`,
  );
}

function isUnpaidBtcInsightsProbe(
  row: PaidRouteRow,
  request: Request,
): boolean {
  return (
    row.kind === "mcp" &&
    row.slug === "btc-insights" &&
    !isPaidOrAuthenticatedRequest(request) &&
    !hasOpeningPaymentProof(request)
  );
}

/** Client opt-in for the unpaid tools/call challenge on HTTP 200. */
const MCP_PAYMENT_RESULT_HEADER = "X-X402-MCP-Result";
const MCP_PAYMENT_RESULT_HEADER_VALUE = "200";

/**
 * `@x402/mcp` createPaymentWrapper answers an unpaid tools/call with a tool
 * result: `isError`, `structuredContent` = the PaymentRequired object, and
 * the same object JSON-encoded in `content[0].text`. The JSON-RPC response
 * is only `{ jsonrpc, id, result }`. A sibling `error` member is forbidden
 * by JSON-RPC 2.0 and is not in the x402 MCP transport example. Default
 * HTTP status stays 402 and `PAYMENT-REQUIRED` stays on the header: that
 * is the CDP probe's payment challenge, and bazaar.md puts the extension
 * on that response. A client may opt into the same body on HTTP 200 with
 * `X-X402-MCP-Result: 200` or `?challenge=mcp`. A payment header forces
 * 402. Challenge-only gates have no header, so their body is unchanged.
 */
function clientOptsIntoMcpPaymentResult(request: Request): boolean {
  if (
    request.headers.get(MCP_PAYMENT_RESULT_HEADER)?.trim() ===
    MCP_PAYMENT_RESULT_HEADER_VALUE
  ) {
    return true;
  }
  try {
    return (
      new URL(request.url).searchParams.get(MCP_PAYMENT_RESULT_QUERY_PARAM) ===
      MCP_PAYMENT_RESULT_QUERY_VALUE
    );
  } catch {
    return false;
  }
}

function mcpPaymentToolResultStatus(
  request: Request,
  eventStreamChallengeReturns200: boolean,
): 200 | 402 {
  if (requestCarriesPaymentHeader(request)) {
    return 402;
  }
  if (clientOptsIntoMcpPaymentResult(request)) {
    return 200;
  }
  if (
    eventStreamChallengeReturns200 &&
    acceptIncludesEventStream(request.headers.get("accept"))
  ) {
    return 200;
  }
  return 402;
}

async function withMcpPaymentToolResult(
  response: Response,
  request: Request,
  requestId: string,
  rpcId: unknown,
  eventStreamChallengeReturns200: boolean,
): Promise<Response> {
  const header =
    response.headers.get("PAYMENT-REQUIRED") ||
    response.headers.get("payment-required");
  if (response.status !== 402 || !header) {
    return response;
  }
  let paymentRequired: Record<string, unknown>;
  try {
    paymentRequired = decodePaymentRequiredHeader(header) as Record<
      string,
      unknown
    >;
  } catch {
    return response;
  }
  try {
    const parsed: unknown = await response.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return response;
    }
  } catch {
    return response;
  }
  const headers = new Headers(response.headers);
  return jsonResponse(
    {
      jsonrpc: "2.0",
      id: rpcId ?? null,
      result: {
        isError: true,
        structuredContent: paymentRequired,
        content: [{ type: "text", text: JSON.stringify(paymentRequired) }],
      },
    },
    mcpPaymentToolResultStatus(request, eventStreamChallengeReturns200),
    requestId,
    headers,
  );
}

export async function handlePaidSessionRequest(
  request: Request,
  requestId: string,
  deps: SessionHandlerDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const matched = parseKindSlug(url.pathname);
  if (!matched) {
    return null;
  }

  const row = findPaidRoute(deps.rows, matched.kind, matched.slug);
  if (!row || !row.enabled) {
    return textResponse("Not Found", 404, requestId);
  }

  const unpaidBtcInsights = isUnpaidBtcInsightsProbe(row, request);
  const btcInsightsRow = row.kind === "mcp" && row.slug === "btc-insights";
  const toolQuery = btcInsightsRow
    ? paidMcpToolQuery(request.url)
    : { present: false, name: null, label: "invalid" };
  const allowlistedQueryTool = (): string | null => {
    if (!toolQuery.name || !row.allowedTools?.includes(toolQuery.name)) {
      return null;
    }
    return toolQuery.name;
  };
  const traceUnpaid = (
    response: Response,
    reason: string,
    rpcMethod?: string,
  ): Response => {
    if (unpaidBtcInsights) {
      logUnpaidBtcInsightsProbe(request, response.status, reason, rpcMethod);
    }
    return response;
  };

  if (request.method !== "POST") {
    if (
      unpaidBtcInsights &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      if (toolQuery.present && !allowlistedQueryTool()) {
        return traceUnpaid(
          jsonResponse(
            unknownToolJsonRpc(null, toolQuery.label),
            400,
            requestId,
          ),
          "unknown_tool",
        );
      }
      const challenge = await deps.paymentGate.verifyOpeningPayment({
        request,
        row,
        requestId,
        toolName: allowlistedQueryTool(),
      });
      if (challenge instanceof Response) {
        return traceUnpaid(challenge, "payment_required");
      }
    }
    return traceUnpaid(
      jsonResponse({ error: "method_not_allowed" }, 405, requestId, {
        Allow: "POST",
      }),
      "method_not_allowed",
    );
  }

  const jsonAccept = acceptsJson(request.headers.get("accept"));
  if (!jsonAccept && !unpaidBtcInsights) {
    return jsonResponse({ error: "not_acceptable" }, 406, requestId);
  }

  if (request.headers.get(SIGNED_PAYMENT_HEADER)) {
    return traceUnpaid(
      jsonResponse({ error: "forged_payment_header_rejected" }, 400, requestId),
      "forged_payment_header_rejected",
    );
  }

  if (!deps.sessionSigningKey) {
    return jsonResponse(
      { error: "session_signing_unconfigured" },
      503,
      requestId,
    );
  }

  const paidOrAuthenticated = isPaidOrAuthenticatedRequest(request);
  /**
   * Agentic Market / unpaid probes often POST with no JSON-RPC body.
   * Challenge via the payment gate (CDP → PAYMENT-REQUIRED; challenge-only
   * → accepts JSON) before requiring a parseable method. Do not IdP-mint
   * here — discovery must not depend on Keycloak.
   */
  const unpaidInvalidBodyChallenge = async (): Promise<Response> => {
    if (toolQuery.present && !allowlistedQueryTool()) {
      return traceUnpaid(
        jsonResponse(unknownToolJsonRpc(null, toolQuery.label), 400, requestId),
        "unknown_tool",
      );
    }
    const challenge = await deps.paymentGate.verifyOpeningPayment({
      request,
      row,
      requestId,
      toolName: allowlistedQueryTool(),
    });
    if (challenge instanceof Response) {
      return traceUnpaid(challenge, "payment_required");
    }
    // Unpaid path should never verify; fail closed if a gate misbehaves.
    return traceUnpaid(
      jsonResponse({ error: "invalid_jsonrpc_body" }, 400, requestId),
      "invalid_jsonrpc_body",
    );
  };

  let bodyJson: unknown;
  try {
    bodyJson = await request.clone().json();
  } catch {
    if (!paidOrAuthenticated) {
      return unpaidInvalidBodyChallenge();
    }
    return jsonResponse({ error: "invalid_json" }, 400, requestId);
  }

  const parsed = parseJsonRpcBody(bodyJson);
  if (!parsed.ok) {
    if (!paidOrAuthenticated) {
      return unpaidInvalidBodyChallenge();
    }
    return jsonResponse({ error: parsed.reason }, 400, requestId);
  }

  if (
    unpaidBtcInsights &&
    !jsonAccept &&
    isFreeMcpMethod(parsed.method.trim())
  ) {
    return traceUnpaid(
      jsonResponse({ error: "not_acceptable" }, 406, requestId),
      "not_acceptable",
    );
  }

  const headerMatch = assertMethodHeaderMatch(
    request.headers.get("Mcp-Method"),
    parsed.method,
  );
  if (!headerMatch.ok) {
    return traceUnpaid(
      jsonResponse({ error: headerMatch.reason }, 400, requestId),
      headerMatch.reason,
    );
  }

  const classification = classifyMethod(parsed.method, row.kind);
  const toolsCallGate = assertAllowedToolsCall({
    method: parsed.method,
    body: parsed.body,
    allowedTools: row.allowedTools,
    rowKind: row.kind,
  });
  const unpaidMissingToolName =
    unpaidBtcInsights &&
    !toolsCallGate.ok &&
    (toolsCallGate.reason === "tools_call_missing_params" ||
      toolsCallGate.reason === "tools_call_missing_name");
  if (!toolsCallGate.ok && !unpaidMissingToolName) {
    if (toolsCallGate.reason === "tools_call_name_not_allowed") {
      const extracted = extractToolsCallName(parsed.body);
      const label = extracted.ok ? toolNameLabel(extracted.name) : "invalid";
      return traceUnpaid(
        jsonResponse(unknownToolJsonRpc(parsed.body.id, label), 400, requestId),
        toolsCallGate.reason,
      );
    }
    return traceUnpaid(
      jsonResponse({ error: toolsCallGate.reason }, 400, requestId),
      toolsCallGate.reason,
    );
  }
  const toolsCallName =
    toolsCallGate.ok && toolsCallGate.name && toolsCallGate.name.length > 0
      ? toolsCallGate.name
      : null;
  if (
    btcInsightsRow &&
    toolQuery.present &&
    toolsCallName &&
    toolQuery.name !== toolsCallName
  ) {
    const queryLabel =
      toolQuery.label === "invalid" ? "invalid" : toolQuery.label;
    return traceUnpaid(
      jsonResponse(
        invalidParamsBody(parsed.body.id, {
          fields: ["name", "tool"],
          message: `tool query ${queryLabel} does not match ${toolNameLabel(toolsCallName)}`,
        }),
        400,
        requestId,
      ),
      "tool_query_mismatch",
    );
  }
  if (
    btcInsightsRow &&
    toolQuery.present &&
    !toolsCallName &&
    !allowlistedQueryTool()
  ) {
    return traceUnpaid(
      jsonResponse(
        unknownToolJsonRpc(parsed.body.id, toolQuery.label),
        400,
        requestId,
      ),
      "unknown_tool",
    );
  }
  const openingToolName = toolsCallName ?? allowlistedQueryTool();
  if (toolsCallName && btcInsightsRow) {
    const args = toolArgumentsFromBody(parsed.body);
    const failure = validateBtcInsightsArguments(toolsCallName, args);
    if (failure) {
      return traceUnpaid(
        jsonResponse(
          invalidParamsBody(parsed.body.id, failure),
          400,
          requestId,
        ),
        "invalid_params",
      );
    }
  }
  const nowMs = (deps.nowMs ?? Date.now)();
  const freeLimit = deps.freeRateLimitPerMinute ?? 60;

  const forwardWithKeycloak = async (
    payment?: {
      payer: string;
      settleRef: string;
      sessionExp: number;
    },
    remintSlot?: IdpRemintSlot | null,
  ): Promise<Response> => {
    const mintScope = assembleKeycloakMintScope(row.requiredScope, row.kind);
    const idp = deps.idpFor(row.kind, mintScope);
    // Paid hops pass a synchronously reserved remint slot (or null when the
    // caller already returned 429). Slot stays on remint failure / cache
    // fallback; released only on clean IdP success.
    // Workers ignore outbound Connection/Keep-Alive. Before MCP prime,
    // forceRefresh mints a live Keycloak hop so the same-host registry
    // initialize is not the first subrequest after CDP/intake idle.
    const forceRefresh = shouldPrimeMcpSession(row.kind, parsed.method);
    let remintFailed = false;
    let token = await idp.getAccessToken(mintScope, { forceRefresh });
    // AppSec L1: forceRefresh failure falls back cache-only (never a second
    // network mint during an IdP outage). Still count the failed remint so
    // the per-jti limiter eventually trips (Copilot #87).
    if (!token.ok && forceRefresh) {
      remintFailed = true;
      token = idp.peekCachedAccessToken(mintScope);
      if (token.ok) {
        console.warn(
          `[x402-session] event=force_refresh_fallback request_id=${requestId}`,
        );
      }
    }
    if (!token.ok) {
      // Paid path: throw so the caller releases the reserved unit (AppSec #87
      // Lead 1 — IdP failure is pre-send). Remint slot stays reserved.
      if (payment) {
        throw Object.assign(new Error("idp_unavailable"), {
          name: "IdpUnavailableError",
        });
      }
      return jsonResponse(
        {
          error: "idp_unavailable",
          message: "Keycloak service credential mint failed.",
        },
        503,
        requestId,
      );
    }
    if (remintSlot && !remintFailed) {
      releaseIdpRemintSlot(remintSlot);
    }
    const upstream = await deps.forwarder.forward(
      {
        requestId,
        kind: row.kind,
        slug: row.slug,
        gatewayPath: row.gatewayPath,
        idpAccessToken: token.accessToken,
        payment,
        // Prime maps registry 401/403 → Worker 502; forwarder invokes this
        // before normalization so Lead 2 eviction still runs (Security #87).
        onBearerRejected: () => {
          idp.clearCache();
        },
      },
      request,
    );
    // Defense in depth for mock / non-prime forwarders that surface raw 401/403.
    if (upstream.status === 401 || upstream.status === 403) {
      idp.clearCache();
    }
    return upstream;
  };

  if (classification.kind === "free") {
    if (!allowFreeRate(freeMethodCallerKey(request), freeLimit, nowMs)) {
      return jsonResponse({ error: "rate_limited" }, 429, requestId);
    }
    // server/discover is MCP-only. An A2A row must not get DiscoverResult
    // or an unpaid service-credential forward if classification regresses.
    if (classification.method === "server/discover" && row.kind !== "mcp") {
      return traceUnpaid(
        challenge402(row, requestId),
        "session_continuing",
        classification.method,
      );
    }
    // Overlay / mint-smoke: never mint Keycloak or proxy unpaid discovery
    // (TA-303). Answer initialize / tools/list / ping locally instead of
    // 404. btc-insights also answers server/discover locally when free
    // forward is on: the upstream pin is 2025-06-18 and does not implement
    // that RPC. Other MCP rows forward it in that case, so they do not
    // advertise the Bitcoin catalog or protocol 2026-07-28.
    const localDiscover =
      classification.method === "server/discover" &&
      row.kind === "mcp" &&
      (row.slug === "btc-insights" || deps.allowFreeForward === false);
    if (localDiscover || deps.allowFreeForward === false) {
      if (!isFreeMcpMethod(classification.method)) {
        return jsonResponse({ error: "method_not_supported" }, 400, requestId);
      }
      const local = localFreeMcpResponse({
        method: classification.method,
        body: parsed.body,
        allowedTools: row.allowedTools,
        requestId,
        slug: row.slug,
      });
      if (unpaidBtcInsights && classification.method === "server/discover") {
        return traceUnpaid(local, "free_method", classification.method);
      }
      return local;
    }
    const upstream = await forwardWithKeycloak();
    if (upstream.status >= 400) {
      return jsonResponse(
        { error: "upstream_error" },
        upstream.status >= 500 ? 502 : upstream.status,
        requestId,
      );
    }
    return await passUpstreamOrRejectStream(upstream, requestId);
  }

  // X-TerraHash-Session-Token is ignored — not a credential on the per-call path.

  // session_continuing (tasks/get|cancel, notifications/cancelled, …)
  // still 402; payment does not open continuing methods.
  if (classification.kind !== "session_opening") {
    return traceUnpaid(
      challenge402(row, requestId),
      "session_continuing",
      parsed.method.trim(),
    );
  }

  // Mint Keycloak BEFORE payment/settle so IdP failure can cancel settle
  // (handler ≥400 / 5xx before charge) when wired through CDP middleware.
  // Scope = path requiredScope + mcp-gateway-web-obo-subject (registry OBO).
  const mintScope = assembleKeycloakMintScope(row.requiredScope, row.kind);
  const idpProbe = deps.idpFor(row.kind, mintScope);
  const probe = await idpProbe.getAccessToken(mintScope);
  if (!probe.ok) {
    return jsonResponse(
      {
        error: "idp_unavailable",
        message: "Keycloak service credential mint failed.",
      },
      503,
      requestId,
    );
  }

  /** Set when verify→registry→settle already delivered the MCP result. */
  let deferredUpstream: Response | null = null;
  /**
   * Leader-only: release paid-hop coalesce after delivery or hop failure.
   * Optional override wakes waiters with an error instead of settled proof.
   */
  let finishOpeningCoalesce:
    ((override?: OpeningHopSharedOutcome) => void) | null = null;

  // Gate 2 Q5: verify → registry 2xx → settle (no charge on registry deny).
  // Concurrent same-paydigest opens coalesce the registry hop.
  const verifiedOrChallenge = await deps.paymentGate.verifyOpeningPayment({
    request,
    row,
    requestId,
    toolName: openingToolName,
  });
  if (verifiedOrChallenge instanceof Response) {
    const challenged =
      unpaidBtcInsights && parsed.method.trim() === "tools/call"
        ? await withMcpPaymentToolResult(
            verifiedOrChallenge,
            request,
            requestId,
            parsed.body.id,
            deps.mcpEventStreamChallengeReturns200 === true,
          )
        : verifiedOrChallenge;
    return traceUnpaid(
      challenged,
      challenged.status === 402 ? "payment_required" : "payment_challenge",
    );
  }
  const verified = verifiedOrChallenge;
  // Use settleCacheKey (not gate cacheKey) so PAYMENT-SIGNATURE replay and
  // verify-path waiters share one isolate coalesce map.
  const openingKey = settleCacheKey({
    digest: verified.idempotencyKey,
    kind: row.kind,
    slug: row.slug,
    price: row.price,
    network: row.network,
  });

  if (paymentAlreadyUsed(openingKey)) {
    return challenge402(row, requestId, "payment_already_used");
  }

  // Claim coalesce synchronously before any await so two map-miss peers
  // cannot both become leaders.
  const existingOpening = inflightOpeningHopsByKey.get(openingKey);
  if (existingOpening) {
    const shared = await existingOpening;
    if (shared.kind === "settled") {
      return challenge402(row, requestId, "payment_already_used");
    }
    return responseFromOpeningHopOutcome(shared, requestId) as Response;
  }

  /** Leader-only: captured MCP body after settle success. */
  let leaderUpstream: Response | null = null;
  let resolveHopDone!: (outcome: OpeningHopSharedOutcome) => void;
  const hopDone = new Promise<OpeningHopSharedOutcome>((resolve) => {
    resolveHopDone = resolve;
  });
  let resolveGrantVisible!: () => void;
  const grantVisible = new Promise<void>((resolve) => {
    resolveGrantVisible = resolve;
  });
  /** When set, waiters receive this instead of hopDone's settled proof. */
  let openingOutcomeOverride: OpeningHopSharedOutcome | null = null;
  // Register before remint/forward / durable spent check so mid-verify peers
  // join this leader. Hold settled outcomes until durable put + body.
  const coalesceWait = (async (): Promise<OpeningHopSharedOutcome> => {
    const outcome = await hopDone;
    if (outcome.kind === "settled") {
      await grantVisible;
    }
    return openingOutcomeOverride ?? outcome;
  })();
  inflightOpeningHopsByKey.set(openingKey, coalesceWait);
  finishOpeningCoalesce = (override?: OpeningHopSharedOutcome): void => {
    if (override) {
      openingOutcomeOverride = override;
    }
    resolveGrantVisible();
    if (inflightOpeningHopsByKey.get(openingKey) === coalesceWait) {
      inflightOpeningHopsByKey.delete(openingKey);
    }
    finishOpeningCoalesce = null;
  };

  // Durable spent check after claiming coalesce so concurrent peers join
  // this leader instead of racing a second registry hop. Ledger throw →
  // fail closed (cannot prove the paydigest is unused across isolates).
  let priorSpent: SessionGrant | null;
  try {
    priorSpent = await deps.store.getByIdempotency(
      verified.idempotencyKey,
      verified.payer,
      row.kind,
      row.slug,
      row.price,
    );
  } catch (err) {
    const reason =
      err instanceof SessionStoreUnavailableError
        ? "session_store_unavailable"
        : "spent_payment_lookup_failed";
    console.warn(
      `[x402-session] event=spent_payment_lookup_fail request_id=${requestId} reason=${reason}`,
    );
    resolveHopDone({
      kind: "error",
      status: 503,
      body: {
        error: "session_store_unavailable",
        message: "Fail closed: spent payment ledger unreachable.",
      },
    });
    finishOpeningCoalesce();
    return jsonResponse(
      {
        error: "session_store_unavailable",
        message: "Fail closed: spent payment ledger unreachable.",
      },
      503,
      requestId,
    );
  }
  if (priorSpent) {
    markPaymentUsed(openingKey);
    resolveHopDone({
      kind: "error",
      status: 402,
      body: { error: "payment_required", reason: "payment_already_used" },
    });
    finishOpeningCoalesce();
    return challenge402(row, requestId, "payment_already_used");
  }

  const hopWork = (async (): Promise<OpeningHopSharedOutcome> => {
    let openingRemintSlot: IdpRemintSlot | null = null;
    if (shouldPrimeMcpSession(row.kind, parsed.method)) {
      openingRemintSlot = tryReserveIdpRemintSlot(
        verified.idempotencyKey,
        row.sessionRateLimit,
        nowMs,
      );
      if (!openingRemintSlot) {
        console.warn(
          `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=false`,
        );
        return {
          kind: "error",
          status: 429,
          body: { error: "idp_remint_rate_limited" },
        };
      }
      if (!attachIdpRemintGlobalSlot(openingRemintSlot, nowMs)) {
        releaseIdpRemintSlot(openingRemintSlot);
        console.warn(
          `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=false`,
        );
        return {
          kind: "error",
          status: 429,
          body: { error: "idp_remint_rate_limited" },
        };
      }
    }

    let idpAccessToken = probe.accessToken;
    if (openingRemintSlot) {
      const reminted = await idpProbe.getAccessToken(mintScope, {
        forceRefresh: true,
      });
      if (!reminted.ok) {
        if (!isUnexpiredAccessToken(probe.expiresAtMs, nowMs)) {
          releaseIdpRemintSlot(openingRemintSlot);
          console.warn(
            `[x402-session] event=force_refresh_fail request_id=${requestId} session_issued=false`,
          );
          return {
            kind: "error",
            status: 503,
            body: {
              error: "idp_unavailable",
              message: "Keycloak remint failed before registry hop.",
            },
          };
        }
        // Remint failed but probe reused — leave paydigest remint slot counted.
        console.warn(
          `[x402-session] event=force_refresh_fallback request_id=${requestId}`,
        );
      } else {
        releaseIdpRemintSlot(openingRemintSlot);
        openingRemintSlot = null;
        idpAccessToken = reminted.accessToken;
      }
    }

    /** Drop pre-settle remint (incl. global) on uncharged failure paths. */
    const releaseUnchargedRemint = (): void => {
      if (openingRemintSlot) {
        releaseIdpRemintSlot(openingRemintSlot);
      }
      openingRemintSlot = null;
    };

    let upstream: Response;
    try {
      // No Payment-Context until settle — registry authz is Keycloak Bearer.
      upstream = await deps.forwarder.forward(
        {
          requestId,
          kind: row.kind,
          slug: row.slug,
          gatewayPath: row.gatewayPath,
          idpAccessToken,
          onBearerRejected: () => {
            idpProbe.clearCache();
          },
        },
        request,
      );
    } catch {
      releaseUnchargedRemint();
      console.warn(
        `[x402-session] event=forward_throw request_id=${requestId} session_issued=false tool=${toolsCallName ?? "-"}`,
      );
      return {
        kind: "error",
        status: 502,
        body: {
          error: "upstream_error",
          upstream_stage: "registry_fetch",
          reason: "registry_fetch_failed",
        },
      };
    }

    const registryForbidden =
      upstream.status === 401 ||
      upstream.status === 403 ||
      (upstream.status === 424 && isWorkerAuthoredUpstreamError(upstream));
    if (registryForbidden) {
      releaseUnchargedRemint();
      idpProbe.clearCache();
      const stage = isWorkerAuthoredUpstreamError(upstream)
        ? "mcp_session_prime"
        : "registry_tools_call";
      cancelUpstreamBody(upstream);
      const forbidden = registryForbiddenResponse(requestId, {
        toolName: toolsCallName,
        stage,
      });
      let body: Record<string, unknown> = { error: "registry_forbidden" };
      try {
        const parsedBody: unknown = await forbidden.clone().json();
        if (
          parsedBody &&
          typeof parsedBody === "object" &&
          !Array.isArray(parsedBody)
        ) {
          body = parsedBody as Record<string, unknown>;
        }
      } catch {
        // Keep default registry_forbidden when body is non-JSON.
      }
      return { kind: "error", status: forbidden.status, body };
    }
    if (upstream.status >= 400) {
      releaseUnchargedRemint();
      const status = upstream.status;
      if (isWorkerAuthoredUpstreamError(upstream)) {
        // Allowlisted prime/forwarder fields only (AppSec #85).
        const body: Record<string, unknown> = { error: "upstream_error" };
        try {
          const parsedBody: unknown = await upstream.clone().json();
          if (
            parsedBody &&
            typeof parsedBody === "object" &&
            !Array.isArray(parsedBody)
          ) {
            const source = parsedBody as Record<string, unknown>;
            for (const key of WORKER_AUTHORED_ERROR_FIELDS) {
              const value = source[key];
              if (typeof value === "string" && value.length > 0) {
                body[key] = value;
              }
            }
          }
        } catch {
          // Keep default upstream_error when body is non-JSON.
        }
        const stage =
          typeof body.upstream_stage === "string"
            ? body.upstream_stage
            : "upstream_error";
        const reason =
          typeof body.reason === "string" ? body.reason : "worker_authored";
        const outStatus =
          body.error === "registry_forbidden" || upstream.status === 424
            ? 424
            : 502;
        console.warn(
          `[x402-session] event=registry_pre_settle_fail request_id=${requestId} upstream_status=${status} upstream_stage=${stage} reason=${reason} tool=${toolsCallName ?? "-"} session_issued=false worker_authored=true`,
        );
        cancelUpstreamBody(upstream);
        return { kind: "error", status: outStatus, body };
      }
      cancelUpstreamBody(upstream);
      console.warn(
        `[x402-session] event=registry_pre_settle_fail request_id=${requestId} upstream_status=${status} tool=${toolsCallName ?? "-"} session_issued=false`,
      );
      return {
        kind: "error",
        status: 502,
        body: {
          error: "upstream_error",
          upstream_stage: "registry_tools_call",
          reason: `paid_upstream_status_${status}`,
        },
      };
    }

    const toolPayload = await previewJsonRpcPayload(upstream);
    const toolCategory = toolPayload
      ? refundableToolErrorCategory(toolPayload)
      : null;
    if (
      toolCategory &&
      toolPayload &&
      !chargeAnyDispatchedCall() &&
      (await claimOpeningUnchargedFailure(deps.store, verified.idempotencyKey))
    ) {
      // Durable uncharged claim — same paydigest cannot hop forever.
      releaseUnchargedRemint();
      cancelUpstreamBody(upstream);
      console.warn(
        `[x402-session] event=uncharged_tool_error request_id=${requestId} category=${toolCategory} session_issued=false`,
      );
      return { kind: "error", status: 200, body: toolPayload };
    }

    const settled = await deps.paymentGate.settleVerifiedPayment({
      verified,
      row,
      requestId,
    });
    if (settled instanceof Response) {
      // Registry delivered but settle failed — return the payment failure,
      // not the unpaid upstream body (Bugbot: hop must not look paid).
      releaseUnchargedRemint();
      cancelUpstreamBody(upstream);
      console.warn(
        `[x402-session] event=settle_fail_after_delivery request_id=${requestId} tool=${toolsCallName ?? "-"}`,
      );
      let body: Record<string, unknown> = {
        error: "payment_settle_failed",
      };
      try {
        const parsedBody: unknown = await settled.clone().json();
        if (
          parsedBody &&
          typeof parsedBody === "object" &&
          !Array.isArray(parsedBody)
        ) {
          body = parsedBody as Record<string, unknown>;
        }
      } catch {
        // Keep default payment_settle_failed when body is non-JSON.
      }
      return { kind: "error", status: settled.status, body };
    }

    try {
      await persistSpentPayment({
        store: deps.store,
        verified,
        proof: settled,
        row,
        nowMs,
      });
    } catch (err) {
      // Fail closed after settle: withhold body and treat as already used so
      // another isolate cannot hop on the same paydigest without a durable row.
      releaseUnchargedRemint();
      cancelUpstreamBody(upstream);
      const reason =
        err instanceof SessionStoreUnavailableError
          ? "session_store_unavailable"
          : "spent_payment_persist_failed";
      console.warn(
        `[x402-session] event=spent_payment_persist_fail request_id=${requestId} reason=${reason}`,
      );
      markPaymentUsed(openingKey);
      return {
        kind: "error",
        status: 503,
        body: {
          error: "session_store_unavailable",
          message:
            "Fail closed: spent payment ledger unreachable after settle.",
        },
      };
    }

    markPaymentUsed(openingKey);
    leaderUpstream = upstream;
    return { kind: "settled", proof: settled };
  })();

  let shared: OpeningHopSharedOutcome;
  try {
    shared = await hopWork;
  } catch {
    // Rejecting hopWork must not leave coalesceWait pending forever.
    shared = {
      kind: "error",
      status: 502,
      body: {
        error: "upstream_error",
        upstream_stage: "registry_fetch",
        reason: "opening_hop_rejected",
      },
    };
  }
  resolveHopDone(shared);
  if (shared.kind === "error") {
    finishOpeningCoalesce?.();
    return responseFromOpeningHopOutcome(shared, requestId) as Response;
  }

  deferredUpstream = leaderUpstream;
  try {
    if (!deferredUpstream) {
      return challenge402(row, requestId);
    }
    const proof = shared.proof;
    const paymentResponseHeader =
      encodePaymentResponseFromSettleRef({
        settleRef: proof.settleRef,
        network: row.network,
        payer: proof.payer,
      }) ?? undefined;

    const tx = proof.settleRef.toLowerCase().startsWith("tx:")
      ? proof.settleRef.slice(3)
      : "-";
    console.warn(
      `[x402-session] event=per_call_settled request_id=${requestId} tool=${toolsCallName ?? "-"} tx=${tx}`,
    );

    // Entitlement report after settle. Fail after settled delivery still
    // returns the tool body (log entitlement_report_fail).
    if (deps.onGrantCreated) {
      const reported = await deps.onGrantCreated({
        settleRef: proof.settleRef,
        payer: proof.payer,
        slug: row.slug,
        kind: row.kind,
        price: row.price,
        jti: proof.idempotencyKey,
      });
      if (!reported.ok) {
        const reason = (reported.reason ?? "entitlement_report_failed").replace(
          /[^a-zA-Z0-9_.:-]/g,
          "_",
        );
        console.warn(
          `[x402-session] event=entitlement_report_fail request_id=${requestId} reason=${reason || "entitlement_report_failed"}`,
        );
      }
    }

    return await passUpstreamOrRejectStream(
      deferredUpstream,
      requestId,
      undefined,
      paymentResponseHeader,
    );
  } finally {
    finishOpeningCoalesce?.();
  }
}

/**
 * Test-only mock payment gate (header ``X-Mock-Payment: payer|settleRef|idem``).
 * Not wired in production index.ts — unit/integration tests only.
 */
export function createHeaderMockPaymentGate(): SessionPaymentGate {
  const requirePayment = async ({
    request,
    row,
    requestId,
  }: {
    request: Request;
    row: PaidRouteRow;
    requestId: string;
  }): Promise<Response | SessionPaymentProof> => {
    const raw = request.headers.get("X-Mock-Payment");
    if (!raw) {
      return challenge402(row, requestId);
    }
    const [payer, settleRef, idempotencyKey] = raw.split("|");
    if (!payer || !settleRef || !idempotencyKey) {
      return challenge402(row, requestId);
    }
    return {
      payer: payer.trim(),
      settleRef: settleRef.trim(),
      idempotencyKey: idempotencyKey.trim(),
    };
  };
  return {
    async verifyOpeningPayment(input) {
      const proof = await requirePayment(input);
      if (proof instanceof Response) {
        return proof;
      }
      return {
        payer: proof.payer,
        verifyPayer: proof.payer,
        idempotencyKey: proof.idempotencyKey,
        paymentPayload: {
          mockSettleRef: proof.settleRef,
          mockGrantId: proof.grantId,
        },
        matched: { mock: true },
        cacheKey: `mock|${proof.idempotencyKey}`,
      };
    },
    async settleVerifiedPayment({ verified }) {
      const payload = verified.paymentPayload as {
        mockSettleRef?: string;
        mockGrantId?: string;
      };
      return {
        payer: verified.payer,
        settleRef: payload.mockSettleRef ?? verified.idempotencyKey,
        idempotencyKey: verified.idempotencyKey,
        grantId: payload.mockGrantId ?? verified.idempotencyKey,
      };
    },
    requirePayment,
  };
}

/** Stub settle mode: session-opening stays closed (404). */
export function createStubPaymentGate(): SessionPaymentGate {
  const closed = async ({ requestId }: { requestId: string }) =>
    textResponse("Not Found", 404, requestId);
  return {
    verifyOpeningPayment: closed,
    settleVerifiedPayment: async ({ requestId }) => closed({ requestId }),
    requirePayment: closed,
  };
}

/**
 * Unpaid challenge only — no verify/settle. Used when a staging opt-in opens
 * a price-table row so IdP mint smoke can observe 402 after a successful
 * Keycloak probe (stub gate would collapse that into an ambiguous 404).
 * Full CDP session settle remains founder-gated separately.
 */
export function createChallengeOnlyPaymentGate(): SessionPaymentGate {
  const challenge = async ({
    row,
    requestId,
  }: {
    row: PaidRouteRow;
    requestId: string;
  }) => challenge402(row, requestId);
  return {
    verifyOpeningPayment: challenge,
    settleVerifiedPayment: async ({ row, requestId }) =>
      challenge({ row, requestId }),
    requirePayment: challenge,
  };
}
