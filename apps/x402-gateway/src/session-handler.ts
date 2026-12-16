/**
 * Per-session paid route handler: POST /v1/paid/:kind/:slug
 *
 * Enforcement order per ADR. Layer B JWT never forwarded upstream.
 * Unpaid requests (no PAYMENT-SIGNATURE, no Layer B session) challenge with
 * 402 before JSON-RPC body/method validation so marketplace probes that
 * only POST empty bodies still observe PAYMENT-REQUIRED / accepts. Paid or
 * session-authenticated requests keep full body validation (400). Allowlisted
 * `tools/call` name checks still run before 402 when a body parses.
 * An unpaid btc-insights probe that omits `params.name` still challenges
 * 402 (fallback catalog tool, or `?tool=` when that query is allowlisted).
 * Unpaid btc-insights tools/call stays HTTP 402 unless the client opts
 * into the same JSON-RPC tool result on HTTP 200 (`X-X402-MCP-Result: 200`
 * or `?challenge=mcp`). A payment header forces 402.
 * `X402_MCP_EVENT_STREAM_CHALLENGE_200` can also select 200 when Accept
 * includes text/event-stream; that flag is off by default.
 * Absent and null `arguments` are validated as `{}` before any 402.
 * Non-object arguments and unknown tool names return JSON-RPC -32602.
 * Keycloak mint failure / upstream ≥400 / timeout → cancel settle (5xx).
 * Dispatched tools/call results that are JSON-RPC validation or
 * upstream-unavailable errors are not charged, up to
 * UNCHARGED_FAILURE_CAP per session; further failures of that kind are
 * charged like successes. Rate-limit stamps stay on those refunds.
 * Other dispatched errors stay charged. Call-cap is reserved (increment)
 * before forward. Release on pre-send failures — including IdP mint
 * failure before the registry hop is dispatched (AppSec #87 Lead 1).
 * Allowlisted tools/call arguments are validated before 402, payment, and
 * any reservation. Once tools/call is sent, keep the unit
 * even on timeout/5xx (AppSec PR #82 Lead 2). IdP remint attempts during an
 * outage are capped by a separate jti remint limiter that does not charge
 * buyer call/rate units. Concurrent callers cannot over-serve a callCap
 * (A/B); durable ledger RMW is serialized (Lead 1). Opening-path registry
 * hops for the same paydigest are isolate-coalesced like Exact settle so
 * one facilitator-valid PAYMENT-SIGNATURE cannot burst uncounted MCP work.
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
  /** Binding X402_SESSION_SIGNING_KEY — required to mint/verify Layer B. */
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
  /** Optional Autopilot entitlement report hook after grant create. */
  onGrantCreated?: (input: {
    settleRef: string;
    payer: string;
    slug: string;
    kind: PaidRouteKind;
    price: string;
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
  "session_expired" | "session_invalid" | "session_call_cap_reached";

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
    session: {
      window_seconds: row.sessionWindowSeconds,
      call_cap: row.sessionCallCap,
      rate_limit: row.sessionRateLimit,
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
 * True when the buyer already presented payment or a Layer B session token.
 * Unpaid probes skip JSON-RPC body validation and challenge 402 first.
 */
function isPaidOrAuthenticatedRequest(request: Request): boolean {
  if (extractPaymentSignature(request)) {
    return true;
  }
  const session = request.headers.get(SESSION_TOKEN_HEADER)?.trim();
  return Boolean(session);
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
 * Shared outcome for isolate-local opening hop coalesce (verify→registry→settle).
 * Waiters rebuild Responses from structured error bodies (Response bodies are
 * single-consume).
 */
type OpeningHopSharedOutcome =
  | { kind: "settled"; proof: SessionPaymentProof }
  | { kind: "error"; status: number; body: Record<string, unknown> };

/**
 * Isolate-local in-flight opening hops keyed by verified payment cacheKey.
 * Serializes concurrent identical opens so only one registry tools/call runs
 * before grant + callCap increment. Entry stays until the deferred callCap
 * increment settles (or the hop fails). Late verify peers re-check durable
 * grant before becoming leader so map-delete cannot mint a second hop
 * (AppSec #99 medium).
 */
const inflightOpeningHopsByKey = new Map<
  string,
  Promise<OpeningHopSharedOutcome>
>();

/** Test-only: clear opening-hop coalesce memo. */
export function resetOpeningHopInflightForTests(): void {
  inflightOpeningHopsByKey.clear();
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
  const nowSec = Math.floor(nowMs / 1000);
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

  const existingToken = request.headers.get(SESSION_TOKEN_HEADER)?.trim() ?? "";
  const openingPaymentProof = hasOpeningPaymentProof(request);
  if (existingToken) {
    const verified = await verifyLayerBJwt(
      existingToken,
      deps.sessionSigningKey,
      { kind: row.kind, slug: row.slug, price: row.price },
      nowSec,
    );
    const jwtInvitesNewSession =
      !verified.ok &&
      (verified.reason === "layer_b_expired" ||
        verified.reason === "layer_b_bad_sig" ||
        verified.reason === "layer_b_malformed" ||
        verified.reason === "layer_b_bad_payload");
    const fallThroughToNewPayment =
      classification.kind === "session_opening" && openingPaymentProof;
    if (!verified.ok) {
      if (verified.reason === "layer_b_price_mismatch" && verified.claims) {
        return sessionCredentialResponse(
          "session_price_mismatch",
          409,
          requestId,
          isoFromUnixSeconds(verified.claims.exp),
        );
      }
      if (jwtInvitesNewSession && fallThroughToNewPayment) {
        // Expired / invalid token must not swallow a new PAYMENT-SIGNATURE.
      } else {
        return challenge402(
          row,
          requestId,
          jwtFailureChallengeReason(verified.reason),
        );
      }
    } else {
      let grant: SessionGrant | null;
      try {
        grant = await deps.store.getByJti(verified.claims.jti);
      } catch (err) {
        if (err instanceof SessionStoreUnavailableError) {
          return jsonResponse(
            {
              error: "session_ledger_unavailable",
              message: "Fail closed: durable session ledger unreachable.",
            },
            503,
            requestId,
          );
        }
        throw err;
      }
      if (!grant) {
        return sessionCredentialResponse(
          "session_unknown",
          401,
          requestId,
          isoFromUnixSeconds(verified.claims.exp),
        );
      }
      if (grant.revoked) {
        return sessionCredentialResponse(
          "session_revoked",
          401,
          requestId,
          isoFromUnixSeconds(verified.claims.exp),
        );
      }
      if (grant.price !== row.price) {
        return sessionCredentialResponse(
          "session_price_mismatch",
          409,
          requestId,
          isoFromUnixSeconds(verified.claims.exp),
        );
      }
      // Session-token reuse: do not re-emit PAYMENT-RESPONSE (CISO F2). Settle
      // proof was already delivered on the grant-opening payment hop; Layer B
      // JWT carries settle_ref for session continuity. Avoid success:true settle
      // headers on 502/429 reuse paths.
      // Remint capacity reserved synchronously before buyer increment / IdP
      // await (Copilot #87 concurrency + all paid session-reuse hops).
      const remintSlot = tryReserveIdpRemintSlot(
        verified.claims.jti,
        row.sessionRateLimit,
        nowMs,
      );
      if (!remintSlot) {
        console.warn(
          `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=true`,
        );
        return remintRateLimitedResponse(requestId, existingToken);
      }
      // Reserve call unit before forward (closes concurrent over-serve + ledger
      // throw before paid work). Release if the paid hop never dispatched.
      const reservationId = newReservationId();
      let reserved: Awaited<ReturnType<SessionStore["increment"]>>;
      try {
        reserved = await deps.store.increment(
          verified.claims.jti,
          nowMs,
          reservationId,
        );
      } catch (err) {
        releaseIdpRemintSlot(remintSlot);
        // N-1: ledger stall may have committed — waitUntil release by id.
        if (err instanceof SessionStoreUnavailableError) {
          await scheduleOrphanRelease(deps, verified.claims.jti, reservationId);
        }
        throw err;
      }
      if (!reserved.ok) {
        // B1: release per-jti only — global was never attached on uncharged wait.
        releaseIdpRemintSlot(remintSlot);
        if (reserved.reason === "cap" && fallThroughToNewPayment) {
          // Exhausted grant must not block a distinct new payment.
        } else {
          return incrementFailureResponse(
            reserved.reason,
            row,
            requestId,
            nowMs,
            grant,
            verified.claims.exp,
          );
        }
      } else {
        const reservedAtMs = reserved.reservedAtMs;
        if (!attachIdpRemintGlobalSlot(remintSlot, nowMs)) {
          releaseIdpRemintSlot(remintSlot);
          await releaseReservedCall(
            deps.store,
            verified.claims.jti,
            reservedAtMs,
            reservationId,
          );
          console.warn(
            `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=true`,
          );
          return remintRateLimitedResponse(requestId, existingToken);
        }
        let upstream: Response;
        try {
          upstream = await forwardWithKeycloak(
            {
              payer: verified.claims.sub,
              settleRef: verified.claims.settle_ref,
              sessionExp: verified.claims.exp,
            },
            remintSlot,
          );
        } catch (err) {
          // AppSec #87 Lead 1: IdP mint failure is pre-send → release buyer unit.
          // Remint slot stays counted on IdP fail / forceRefresh-miss fallback.
          const idpFail =
            err instanceof Error && err.name === "IdpUnavailableError";
          if (idpFail || shouldReleaseAfterForwardThrow(err)) {
            await releaseReservedCall(
              deps.store,
              verified.claims.jti,
              reservedAtMs,
              reservationId,
            );
          } else {
            await clearKeptReservation(
              deps.store,
              verified.claims.jti,
              reservationId,
            );
          }
          // Align with first-payment path (AppSec L4): paid upstream/forward
          // failures after a session exists are 502 upstream_error + session,
          // not a rethrow (outer catch maps unrethrown ledger errors to 503).
          console.warn(
            `[x402-session] event=${idpFail ? "idp_unavailable" : "forward_throw"} request_id=${requestId} session_issued=true`,
          );
          return paidUpstreamErrorResponseLogged(requestId, existingToken);
        }
        // Session reuse: settle_id was already reported ok at grant create —
        // do not re-post paid_undelivered under the same settle_id (Luxor).
        return finishReservedPaidUpstream(
          deps.store,
          verified.claims.jti,
          reservedAtMs,
          reservationId,
          upstream,
          requestId,
          existingToken,
          paidUpstreamErrorResponse(requestId, existingToken),
          undefined,
          undefined,
          sessionMeteringFromGrant(reserved.grant),
        );
      }
    }
  }

  // session_continuing (tasks/get|cancel, notifications/cancelled, …)
  // requires an existing Layer B token above — never open a new grant by
  // paying on a continuing method (would let any payer poll/cancel shared
  // Keycloak work).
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

  // Pre-settle grant replay: PAYMENT-SIGNATURE digests to paydigest:* before
  // CDP settle so lost responses / entitlement 503s do not re-charge EIP-3009.
  // Re-check resource origin + accepted network (digest covers auth only).
  let paymentOrChallenge: Response | SessionPaymentProof | null = null;
  /** Set when verify→registry→settle already delivered the MCP result. */
  let deferredUpstream: Response | null = null;
  /**
   * Pre-settle remint used paydigest as the limiter key. When remint failed
   * but probe reused, re-stamp against grant.jti after put so session reuse
   * remint accounting matches settle-first behavior (Copilot #87).
   */
  let deferredRemintFailedForJti = false;
  let deferredRemintPaydigestSlot: IdpRemintSlot | null = null;
  /**
   * Leader-only: release opening-hop coalesce after the opening hop is counted
   * (deferred callCap increment) or the hop failed. Optional override wakes
   * waiters with an error when deferred increment fail-closes so they cannot
   * take the counted remint+forward path (AppSec #99).
   */
  let finishOpeningCoalesce:
    ((override?: OpeningHopSharedOutcome) => void) | null = null;
  const signatureHeader = extractPaymentSignature(request);
  if (signatureHeader) {
    const replayKeys = await paymentSignatureReplayKeys(
      signatureHeader,
      row.network,
    );
    if (replayKeys) {
      const resourceUrl = serverAuthoredSessionResourceUrl(request, row);
      const resourcePath = paidSessionResourcePath(row);
      const replayBound =
        paymentResourceAuthorizesOpening({
          paymentPayload: replayKeys.paymentPayload,
          resourceUrl,
          resourcePath,
          toolName: openingToolName,
          allowedTools: row.allowedTools,
          perToolResource: row.kind === "mcp" && row.slug === "btc-insights",
        }) && paymentAcceptedMatchesRow(replayKeys.paymentPayload, row);
      if (replayBound) {
        const prior = await deps.store.getByIdempotency(
          replayKeys.idempotencyKey,
          replayKeys.payer,
          row.kind,
          row.slug,
          row.price,
        );
        if (prior) {
          const blocked = replayedGrantBlocksNewSession(
            prior,
            nowMs,
            row,
            requestId,
          );
          if (blocked) {
            // Same paydigest after revoke / expiry / cap must not remint
            // (Copilot #76). Drop isolate settle-proof so requirePayment
            // cannot remint either. A distinct PAYMENT-SIGNATURE still
            // opens a fresh grant.
            forgetSettledProof(
              settleCacheKey({
                digest: replayKeys.idempotencyKey,
                kind: row.kind,
                slug: row.slug,
                price: row.price,
                network: row.network,
              }),
            );
            return blocked;
          }
          // Replay found a live grant — drain in-flight opening hop and honor
          // deferred-increment fail-close (402/503) like verify waiters
          // (AppSec #99 r4862139255). Do not discard a shared error outcome.
          const replayOpeningKey = settleCacheKey({
            digest: replayKeys.idempotencyKey,
            kind: row.kind,
            slug: row.slug,
            price: row.price,
            network: row.network,
          });
          const inflightOpening =
            inflightOpeningHopsByKey.get(replayOpeningKey);
          if (inflightOpening) {
            const shared = await inflightOpening;
            const resolved = responseFromOpeningHopOutcome(shared, requestId);
            if (resolved instanceof Response) {
              return resolved;
            }
            paymentOrChallenge = resolved;
          } else {
            paymentOrChallenge = proofFromGrant(prior);
          }
        }
      }
    }
  }
  if (!paymentOrChallenge) {
    // Gate 2 Q5: verify → registry 2xx → settle (no charge on registry deny).
    // Concurrent same-paydigest opens coalesce the registry hop (AppSec #98).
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

    // Claim coalesce synchronously before any await so two map-miss peers
    // cannot both become leaders during getByIdempotency (AppSec #99
    // r4862139274). Existing entry → waiter; empty → register then grant check.
    const existingOpening = inflightOpeningHopsByKey.get(openingKey);
    if (existingOpening) {
      const shared = await existingOpening;
      const resolved = responseFromOpeningHopOutcome(shared, requestId);
      if (resolved instanceof Response) {
        return resolved;
      }
      // Waiter: reuse settle proof; deliver via counted post-grant path only.
      paymentOrChallenge = resolved;
    } else {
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
      // Register before remint/forward / durable grant await so mid-verify
      // peers and concurrent map-miss peers join this leader. Hold settled
      // outcomes until deferred callCap increment (AppSec / Bugbot #99).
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

      // Late verify / concurrent peers: durable grant may already exist.
      // Re-check after claiming the map so we skip a second pre-increment hop
      // without leaving a window where another peer can also claim leadership.
      const priorAfterVerify = await deps.store.getByIdempotency(
        verified.idempotencyKey,
        verified.payer,
        row.kind,
        row.slug,
        row.price,
      );
      if (priorAfterVerify) {
        const blocked = replayedGrantBlocksNewSession(
          priorAfterVerify,
          nowMs,
          row,
          requestId,
        );
        if (blocked) {
          forgetSettledProof(openingKey);
          let body: Record<string, unknown> = { error: "payment_required" };
          try {
            const parsed: unknown = await blocked.clone().json();
            if (
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed)
            ) {
              body = parsed as Record<string, unknown>;
            }
          } catch {
            // Keep default payment_required when body is non-JSON.
          }
          resolveHopDone({
            kind: "error",
            status: blocked.status,
            body,
          });
          finishOpeningCoalesce();
          return blocked;
        }
        const proof = proofFromGrant(priorAfterVerify);
        resolveHopDone({ kind: "settled", proof });
        finishOpeningCoalesce();
        paymentOrChallenge = proof;
      } else {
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
              // Remint failed but probe reused — re-stamp against grant.jti after settle.
              deferredRemintFailedForJti = true;
              deferredRemintPaydigestSlot = openingRemintSlot;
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
            // Failed remint sets both refs to the same slot — release once.
            const slot = openingRemintSlot ?? deferredRemintPaydigestSlot;
            if (slot) {
              releaseIdpRemintSlot(slot);
            }
            openingRemintSlot = null;
            deferredRemintPaydigestSlot = null;
            deferredRemintFailedForJti = false;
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
            (upstream.status === 424 &&
              isWorkerAuthoredUpstreamError(upstream));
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
              const parsed: unknown = await forbidden.clone().json();
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              ) {
                body = parsed as Record<string, unknown>;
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
              // Allowlisted prime/forwarder fields only; no session yet (AppSec #85).
              const body: Record<string, unknown> = { error: "upstream_error" };
              try {
                const parsed: unknown = await upstream.clone().json();
                if (
                  parsed &&
                  typeof parsed === "object" &&
                  !Array.isArray(parsed)
                ) {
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
              const stage =
                typeof body.upstream_stage === "string"
                  ? body.upstream_stage
                  : "upstream_error";
              const reason =
                typeof body.reason === "string"
                  ? body.reason
                  : "worker_authored";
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
            (await claimOpeningUnchargedFailure(
              deps.store,
              verified.idempotencyKey,
            ))
          ) {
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
              const parsed: unknown = await settled.clone().json();
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              ) {
                body = parsed as Record<string, unknown>;
              }
            } catch {
              // Keep default payment_settle_failed when body is non-JSON.
            }
            return { kind: "error", status: settled.status, body };
          }

          leaderUpstream = upstream;
          return { kind: "settled", proof: settled };
        })();

        let shared: OpeningHopSharedOutcome;
        try {
          shared = await hopWork;
        } catch {
          // Rejecting hopWork must not leave coalesceWait pending forever
          // (Bugbot #99: failed hop wedges payment coalesce).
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
        paymentOrChallenge = shared.proof;
        deferredUpstream = leaderUpstream;
        // Coalesce stays held until deferred callCap increment below.
      }
    }
  }
  if (paymentOrChallenge instanceof Response) {
    return paymentOrChallenge;
  }

  const proofCacheKey = settleCacheKey({
    digest: paymentOrChallenge.idempotencyKey,
    kind: row.kind,
    slug: row.slug,
    price: row.price,
    network: row.network,
  });

  let grant: SessionGrant | null = null;
  let sessionJwt = "";
  let grantDurable = false;
  try {
    grant = await deps.store.getByIdempotency(
      paymentOrChallenge.idempotencyKey,
      paymentOrChallenge.payer,
      row.kind,
      row.slug,
      row.price,
    );

    if (grant) {
      const blocked = replayedGrantBlocksNewSession(
        grant,
        nowMs,
        row,
        requestId,
      );
      if (blocked) {
        // Isolate settle-proof cache can outlive a revoke / cap. Refuse remint
        // on the same paydigest; buyer needs a new PAYMENT-SIGNATURE.
        forgetSettledProof(proofCacheKey);
        finishOpeningCoalesce?.();
        return blocked;
      }
    }

    if (grant) {
      // AppSec PR #53 L1: stores do not keep the bearer JWT. Re-sign from
      // grant metadata (same jti/exp) for idempotent payment replay.
      sessionJwt = await signLayerBJwt(
        buildLayerBClaimsFromGrant(grant, nowSec),
        deps.sessionSigningKey,
      );
      // Durable grant owns replay; drop settle→put bridge entry.
      forgetSettledProof(proofCacheKey);
    } else {
      const claims = buildLayerBClaims({
        payerCaip10: paymentOrChallenge.payer,
        kind: row.kind,
        slug: row.slug,
        price: row.price,
        settleRef: paymentOrChallenge.settleRef,
        grantId: paymentOrChallenge.grantId ?? paymentOrChallenge.settleRef,
        windowSeconds: row.sessionWindowSeconds,
        cap: row.sessionCallCap,
        nowSec,
      });
      sessionJwt = await signLayerBJwt(claims, deps.sessionSigningKey);

      // Persist grant before entitlement report so a report 503 can replay
      // without a second CDP settle (Bugbot: settle-before-replay).
      grant = await deps.store.put({
        jti: claims.jti,
        // Intentionally not persisted by createGrantFromPut / durable write.
        token: sessionJwt,
        settleRef: paymentOrChallenge.settleRef,
        payer: paymentOrChallenge.payer,
        slug: row.slug,
        kind: row.kind,
        price: row.price,
        idempotencyKey: paymentOrChallenge.idempotencyKey,
        expiresAtMs: claims.exp * 1000,
        callCap: row.sessionCallCap,
        rateLimit: row.sessionRateLimit,
        grantId: claims.grant_id,
      });
      // Re-sign from the grant the store actually kept (concurrent put may
      // return a different jti). Never return a JWT whose jti is not stored.
      sessionJwt = await signLayerBJwt(
        buildLayerBClaimsFromGrant(grant, nowSec),
        deps.sessionSigningKey,
      );
      // Settle-proof cache is settle→persist only (Copilot #76).
      forgetSettledProof(proofCacheKey);
    }
    grantDurable = true;
  } finally {
    // Opening-hop leaders keep coalesce held through deferred callCap
    // increment so waiters cannot steal the unit and run a second registry
    // hop (AppSec #99). Release on non-deferred paths or grant failures.
    if (!deferredUpstream || !grantDurable) {
      finishOpeningCoalesce?.();
    }
  }

  if (!grant) {
    finishOpeningCoalesce?.();
    return challenge402(row, requestId);
  }
  const postPutBlock = replayedGrantBlocksNewSession(
    grant,
    nowMs,
    row,
    requestId,
  );
  if (postPutBlock) {
    finishOpeningCoalesce?.();
    return postPutBlock;
  }

  if (deferredRemintFailedForJti) {
    // Keep the paydigest remint slot (including isolate-wide global stamp)
    // until the remint window evicts it — releasing would drop the global
    // count and break AppSec #87 residual 2. Also stamp grant.jti so
    // session-reuse remint limiting still sees the failed open remint.
    deferredRemintPaydigestSlot = null;
    tryReserveIdpRemintSlot(grant.jti, row.sessionRateLimit, nowMs);
  }

  // Authoritative x402 settle proof for buyers (Autopilot probe). Same tx as
  // Layer B settle_ref — never invent when settle_ref is malformed.
  const paymentResponseHeader =
    encodePaymentResponseFromSettleRef({
      settleRef: grant.settleRef,
      network: row.network,
      payer: grant.payer,
    }) ?? undefined;

  // Report after grant put. Intake is settle_id-idempotent; retries after a
  // fail-closed 503 re-post without re-settling when the grant is still
  // findable (DO-backed store across isolates; memory only within isolate).
  // When MCP already delivered (deferred settle), keep the grant + session on
  // entitlement miss so the client can retry free (Q5 paid_undelivered policy).
  if (deps.onGrantCreated) {
    const reported = await deps.onGrantCreated({
      settleRef: paymentOrChallenge.settleRef,
      payer: paymentOrChallenge.payer,
      slug: row.slug,
      kind: row.kind,
      price: row.price,
      jti: grant.jti,
    });
    if (!reported.ok) {
      const sessionGrantDurable = deps.store instanceof DurableSessionStore;
      const reason = (reported.reason ?? "entitlement_report_failed").replace(
        /[^a-zA-Z0-9_.:-]/g,
        "_",
      );
      console.warn(
        `[x402-session] event=entitlement_report_fail request_id=${requestId} reason=${reason || "entitlement_report_failed"} session_grant_durable=${sessionGrantDurable ? "true" : "false"}`,
      );
      if (!deferredUpstream) {
        // AppSec G6: no session token when MCP has not been delivered yet.
        return jsonResponse(
          {
            error: "entitlement_ledger_unavailable",
            message: "Fail closed: entitlement ledger unreachable.",
          },
          503,
          requestId,
        );
      }
    }
  }

  if (deferredUpstream) {
    // Count the delivered opening call against the new grant, then apply the
    // same streaming/SSE disposition as the post-settle forward path.
    // Keep opening coalesce held until this increment settles so waiters
    // cannot consume callCap and forward a second tools/call (AppSec #99).
    try {
      const reservationId = newReservationId();
      let reservedAtMs = nowMs;
      let reservedGrant = grant;
      try {
        const reserved = await deps.store.increment(
          grant.jti,
          nowMs,
          reservationId,
        );
        if (!reserved.ok) {
          // Never return an uncounted opening hop body (AppSec #98 medium).
          // Fail-close waiters too — do not wake them as settled (AppSec #99).
          cancelUpstreamBody(deferredUpstream);
          const failed = incrementFailureResponse(
            reserved.reason,
            row,
            requestId,
            nowMs,
            grant,
          );
          console.warn(
            `[x402-session] event=deferred_settle_ok request_id=${requestId} tool=${toolsCallName ?? "-"} tx=${grant.settleRef.startsWith("tx:") ? grant.settleRef.slice(3) : "-"} increment=${reserved.reason}`,
          );
          let failedBody: Record<string, unknown> = {
            error: "payment_required",
          };
          try {
            const parsed: unknown = await failed.clone().json();
            if (
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed)
            ) {
              failedBody = parsed as Record<string, unknown>;
            }
          } catch {
            // Keep default payment_required when body is non-JSON.
          }
          finishOpeningCoalesce?.({
            kind: "error",
            status: failed.status,
            body: failedBody,
          });
          return withHeaders(
            failed,
            requestId,
            sessionJwt,
            paymentResponseHeader,
          );
        }
        reservedAtMs = reserved.reservedAtMs;
        reservedGrant = reserved.grant;
      } catch {
        // Ledger throw: withhold body and wake waiters with error so they
        // cannot remint+forward a second tools/call (AppSec #99 r4862035417).
        cancelUpstreamBody(deferredUpstream);
        console.warn(
          `[x402-session] event=deferred_settle_ok request_id=${requestId} tool=${toolsCallName ?? "-"} tx=${grant.settleRef.startsWith("tx:") ? grant.settleRef.slice(3) : "-"} ledger=unavailable`,
        );
        const ledgerUnavailableBody = {
          error: "session_ledger_unavailable",
          message:
            "Fail closed: session ledger unreachable after paid delivery.",
        };
        finishOpeningCoalesce?.({
          kind: "error",
          status: 503,
          body: ledgerUnavailableBody,
        });
        return withHeaders(
          jsonResponse(ledgerUnavailableBody, 503, requestId),
          requestId,
          sessionJwt,
          paymentResponseHeader,
        );
      }
      console.warn(
        `[x402-session] event=deferred_settle_ok request_id=${requestId} tool=${toolsCallName ?? "-"} tx=${grant.settleRef.startsWith("tx:") ? grant.settleRef.slice(3) : "-"}`,
      );
      return finishReservedPaidUpstream(
        deps.store,
        grant.jti,
        reservedAtMs,
        reservationId,
        deferredUpstream,
        requestId,
        sessionJwt,
        paidUpstreamErrorResponse(requestId, sessionJwt, {
          paymentResponseHeader,
        }),
        paymentResponseHeader,
        {
          settleRef: grant.settleRef,
          payer: grant.payer,
          slug: row.slug,
          kind: row.kind,
          price: row.price,
          onPaidUndelivered: deps.onPaidUndelivered,
          toolName: toolsCallName,
        },
        sessionMeteringFromGrant(reservedGrant),
      );
    } finally {
      finishOpeningCoalesce?.();
    }
  }

  // Remint slot before buyer increment (Copilot #87): exhausted limiter must
  // 429 without charging a call unit — do not rely on best-effort refund.
  let openingRemintSlot: IdpRemintSlot | null = null;
  if (shouldPrimeMcpSession(row.kind, parsed.method)) {
    openingRemintSlot = tryReserveIdpRemintSlot(
      grant.jti,
      row.sessionRateLimit,
      nowMs,
    );
    if (!openingRemintSlot) {
      console.warn(
        `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=true`,
      );
      return remintRateLimitedResponse(
        requestId,
        sessionJwt,
        paymentResponseHeader,
      );
    }
  }

  // Reserve before forward so concurrent callers cannot over-serve callCap
  // and ledger failures cannot leave paid work uncounted (AppSec PR #82 A/B).
  // Release only when the paid hop never dispatched (Lead 2).
  const reservationId = newReservationId();
  let reserved: Awaited<ReturnType<SessionStore["increment"]>>;
  try {
    reserved = await deps.store.increment(grant.jti, nowMs, reservationId);
  } catch (err) {
    if (openingRemintSlot) {
      releaseIdpRemintSlot(openingRemintSlot);
    }
    // N-1: ledger stall may have committed — waitUntil release by id.
    if (err instanceof SessionStoreUnavailableError) {
      await scheduleOrphanRelease(deps, grant.jti, reservationId);
    }
    throw err;
  }
  if (!reserved.ok) {
    if (openingRemintSlot) {
      // B1: per-jti only; global never attached on uncharged increment fail.
      releaseIdpRemintSlot(openingRemintSlot);
    }
    return incrementFailureResponse(
      reserved.reason,
      row,
      requestId,
      nowMs,
      grant,
    );
  }
  const reservedAtMs = reserved.reservedAtMs;
  if (
    openingRemintSlot &&
    !attachIdpRemintGlobalSlot(openingRemintSlot, nowMs)
  ) {
    releaseIdpRemintSlot(openingRemintSlot);
    await releaseReservedCall(
      deps.store,
      grant.jti,
      reservedAtMs,
      reservationId,
    );
    console.warn(
      `[x402-session] event=idp_remint_rate_limited request_id=${requestId} session_issued=true`,
    );
    return remintRateLimitedResponse(
      requestId,
      sessionJwt,
      paymentResponseHeader,
    );
  }

  // Pre-payment probe only proves IdP availability. After CDP settle +
  // entitlement intake idle, remint with forceRefresh immediately before
  // registry MCP prime. Workers ignore outbound Connection headers
  // (developers.cloudflare.com/workers/runtime-apis/nodejs/http/:
  // "Connection headers are not used"); a network mint is the supported
  // same-host warm path.
  let idpAccessToken = probe.accessToken;
  if (openingRemintSlot) {
    const reminted = await idpProbe.getAccessToken(mintScope, {
      forceRefresh: true,
    });
    if (!reminted.ok) {
      // AppSec L1 / residual #3: reuse probe only while unexpired (same skew
      // as isolate cache peek). Keep remint slot (failed remint counted).
      if (!isUnexpiredAccessToken(probe.expiresAtMs, nowMs)) {
        await releaseReservedCall(
          deps.store,
          grant.jti,
          reservedAtMs,
          reservationId,
        );
        console.warn(
          `[x402-session] event=force_refresh_fail request_id=${requestId} session_issued=true`,
        );
        return paidUpstreamErrorResponseLogged(
          requestId,
          sessionJwt,
          paymentResponseHeader,
        );
      }
      console.warn(
        `[x402-session] event=force_refresh_fallback request_id=${requestId}`,
      );
      idpAccessToken = probe.accessToken;
    } else {
      releaseIdpRemintSlot(openingRemintSlot);
      idpAccessToken = reminted.accessToken;
    }
  }

  let upstream: Response;
  try {
    upstream = await deps.forwarder.forward(
      {
        requestId,
        kind: row.kind,
        slug: row.slug,
        gatewayPath: row.gatewayPath,
        idpAccessToken,
        payment: {
          payer: grant.payer,
          settleRef: grant.settleRef,
          sessionExp: Math.floor(grant.expiresAtMs / 1000),
        },
        onBearerRejected: () => {
          idpProbe.clearCache();
        },
      },
      request,
    );
  } catch (err) {
    if (shouldReleaseAfterForwardThrow(err)) {
      await releaseReservedCall(
        deps.store,
        grant.jti,
        reservedAtMs,
        reservationId,
      );
    } else {
      await clearKeptReservation(deps.store, grant.jti, reservationId);
    }
    // Grant already persisted — never drop the session token on a throw.
    console.warn(
      `[x402-session] event=forward_throw request_id=${requestId} session_issued=true`,
    );
    return paidUpstreamErrorResponseLogged(
      requestId,
      sessionJwt,
      paymentResponseHeader,
    );
  }
  // Defense in depth for mock / non-prime forwarders that surface raw 401/403.
  if (upstream.status === 401 || upstream.status === 403) {
    idpProbe.clearCache();
  }
  // Buyer already paid and grant exists — still return the session token on
  // upstream_error so the client can retry within the entitlement window.
  // Do not echo upstream_status (internal registry/IdP codes).
  // Grant already reported ok (opening settle / replay) — undelivered marks
  // stay on the deferred-settle opening path only (Luxor settle_id conflict).
  return finishReservedPaidUpstream(
    deps.store,
    grant.jti,
    reservedAtMs,
    reservationId,
    upstream,
    requestId,
    sessionJwt,
    paidUpstreamErrorResponse(requestId, sessionJwt, {
      paymentResponseHeader,
    }),
    paymentResponseHeader,
    undefined,
    sessionMeteringFromGrant(reserved.grant),
  );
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
