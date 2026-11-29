/**
 * Gate 2 (F-02 / TA-243): after CDP product settle → Autopilot entitlement report.
 * Gate 2 paid MCP: session `onGrantCreated` → same intake with MCP deliverable.
 *
 * Wires `x402ResourceServer.onAfterSettle` to the default-off EntitlementClient.
 * Live reporting stays fail-closed (`X402_ENTITLEMENT_REPORT_ENABLED=false`).
 * Product afterSettle failures must not abort an on-chain-successful settle.
 * Session grant create fail-closes when reporting is enabled and intake fails.
 *
 * Product identity is gated on the **server request path** from settle
 * transportContext (not client-supplied PAYMENT-SIGNATURE resource.url).
 * No MG JWT mint for CDP Path B. HMAC shared secret ≠ settlement proof.
 */

import type { x402ResourceServer } from "@x402/core/server";
import {
  createDisabledEntitlementClient,
  createHttpEntitlementTransport,
  EntitlementClient,
  type EntitlementReportResult,
} from "./entitlement-client";
import {
  entitlementAccessServiceToken,
  entitlementIntakeUrl,
  entitlementReportEnabled,
  entitlementSharedSecret,
  PAID_PRODUCT_PATH,
  type WorkerEnv,
} from "./env";
import type { PaidRouteKind } from "./paid-routes";
import {
  digestPaymentPayloadMaterial,
  mapFacilitatorReceiptToSettleEvidence,
  normalizeTxHash,
  type FacilitatorSettleReceipt,
} from "./settle-evidence-mapper";

export const PRODUCT_RESOURCE_ID = "btc.network_overview";

/** Autopilot resource_id for paid MCP session grants. */
export function mcpSessionResourceId(slug: string): string {
  return `mcp.session.${slug.trim().toLowerCase()}`;
}

/** Fallback host when transport adapter URL is unavailable (offline fixtures). */
export const PRODUCT_RESOURCE_URL_FALLBACK = `https://terrahash-x402.local${PAID_PRODUCT_PATH}`;

export type ProductSettleReportInput = {
  client: EntitlementClient;
  receipt: FacilitatorSettleReceipt;
  network: string;
  price: string;
  payTo: string;
  /** Server-authored product resource URL (never client PAYMENT-SIGNATURE URL). */
  resourceUrl: string;
  resourceId?: string;
  requestId: string;
  deliverable?: Record<string, unknown> | null;
  paymentPayloadDigest?: string | null;
};

export type SessionSettleReportInput = {
  client: EntitlementClient;
  /** Must be `tx:{0x+64 hex}` from CDP settle (TA-250); never invented. */
  settleRef: string;
  network: string;
  price: string;
  payTo: string;
  /** Server-authored session resource URL. */
  resourceUrl: string;
  slug: string;
  kind: PaidRouteKind;
  requestId: string;
  deliverable?: Record<string, unknown> | null;
  paymentPayloadDigest?: string | null;
};

/**
 * Minimal MCP session deliverable for Gate 2 grant→replay (TA-250 shape).
 */
export function mcpSessionDeliverable(input: {
  slug: string;
  kind: PaidRouteKind;
}): Record<string, unknown> {
  return {
    resource: mcpSessionResourceId(input.slug),
    kind: input.kind,
    slug: input.slug,
    status: "ok",
    session: true,
  };
}

/**
 * Parse `tx:{hash}` settle_ref into a facilitator receipt fragment.
 * Rejects malformed refs so we never invent settle_id.
 */
export function receiptFromSessionSettleRef(
  settleRef: string,
): FacilitatorSettleReceipt | null {
  const raw = settleRef.trim().toLowerCase();
  if (!raw.startsWith("tx:")) {
    return null;
  }
  const hash = raw.slice(3);
  const normalized = normalizeTxHash({ transaction: hash });
  if (!normalized) {
    return null;
  }
  return {
    success: true,
    transaction: normalized,
    settleStatus: "confirmed",
  };
}

/**
 * True when the settled **server** path is the Option B product route.
 * Do not use client-supplied resource.url for this gate.
 */
export function isProductSettleRequestPath(requestPath: string): boolean {
  const path = requestPath.trim();
  if (!path) {
    return false;
  }
  try {
    // Absolute URLs are accepted only for offline helpers; live gate uses path.
    if (path.includes("://")) {
      return new URL(path).pathname === PAID_PRODUCT_PATH;
    }
  } catch {
    return false;
  }
  return path === PAID_PRODUCT_PATH;
}

/**
 * Extract the HTTP request path the resource server actually settled.
 * Prefers `HTTPTransportContext.request.path` / adapter.getPath().
 */
export function resolveSettledRequestPath(
  transportContext: unknown,
): string | null {
  if (!transportContext || typeof transportContext !== "object") {
    return null;
  }
  const root = transportContext as Record<string, unknown>;
  const request = root.request;
  if (request && typeof request === "object") {
    const req = request as Record<string, unknown>;
    if (typeof req.path === "string" && req.path.trim().length > 0) {
      return req.path.trim();
    }
    if (
      typeof req.decodedPath === "string" &&
      req.decodedPath.trim().length > 0
    ) {
      return req.decodedPath.trim();
    }
    const adapter = req.adapter;
    if (adapter && typeof adapter === "object") {
      const getPath = (adapter as { getPath?: () => string }).getPath;
      if (typeof getPath === "function") {
        const path = String(getPath.call(adapter) ?? "").trim();
        if (path.length > 0) {
          return path;
        }
      }
    }
  }
  if (typeof root.path === "string" && root.path.trim().length > 0) {
    return root.path.trim();
  }
  return null;
}

/**
 * Build a server-authored absolute resource URL for Autopilot evidence.
 * Never copies client PAYMENT-SIGNATURE resource.url.
 */
export function serverAuthoredProductResourceUrl(
  transportContext: unknown,
): string {
  if (!transportContext || typeof transportContext !== "object") {
    return PRODUCT_RESOURCE_URL_FALLBACK;
  }
  const root = transportContext as Record<string, unknown>;
  const request = root.request;
  if (request && typeof request === "object") {
    const adapter = (request as Record<string, unknown>).adapter;
    if (adapter && typeof adapter === "object") {
      const getUrl = (adapter as { getUrl?: () => string }).getUrl;
      if (typeof getUrl === "function") {
        try {
          const parsed = new URL(String(getUrl.call(adapter)));
          parsed.pathname = PAID_PRODUCT_PATH;
          parsed.search = "";
          parsed.hash = "";
          return parsed.toString();
        } catch {
          // fall through
        }
      }
    }
  }
  return PRODUCT_RESOURCE_URL_FALLBACK;
}

/**
 * Pull facilitator settle id from loose CDP / mock receipt shapes.
 * Mapper still canonicalizes on valid tx (`tx:{hash}`) when present so this
 * value cannot dual-key with a later tx-only report (PR #45 Lead 2).
 */
export function extractSettleIdFromSettleResult(result: {
  extra?: Record<string, unknown> | null;
  extensions?: Record<string, unknown> | null;
  settleId?: unknown;
}): string | null {
  const direct = result.settleId;
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct.trim();
  }
  for (const bag of [result.extra, result.extensions]) {
    if (!bag || typeof bag !== "object") {
      continue;
    }
    const candidate =
      bag.settleId ?? bag.settle_id ?? bag.settlementId ?? bag.settlement_id;
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
}

/**
 * Server-derived request_id (PR #44 Lead 2). Never trust buyer payload extras
 * (`requestId` / `request_id` are not in the EVM authorization signature).
 */
export function deriveSettleRequestId(result: {
  transaction?: string;
  extra?: Record<string, unknown> | null;
  extensions?: Record<string, unknown> | null;
  settleId?: unknown;
}): string {
  const settleId = extractSettleIdFromSettleResult(result);
  if (settleId) {
    return `settle-id-${settleId}`;
  }
  const tx =
    typeof result.transaction === "string" ? result.transaction.trim() : "";
  if (tx.length > 0) {
    return `settle-tx-${tx.toLowerCase()}`;
  }
  return "settle-unknown";
}

/**
 * Map mocked/live settle receipt → Autopilot wire → entitlement report.
 * Offline Gate 2 entry point (D4/D5/D6). Caller supplies server-authored URL.
 */
export async function reportProductSettleEvidence(
  input: ProductSettleReportInput,
): Promise<EntitlementReportResult> {
  if (!isProductSettleRequestPath(input.resourceUrl)) {
    // Defense in depth: reject non-product URLs even in the offline helper.
    return {
      kind: "disabled",
      message: "entitlement report skipped: not product settle resource",
    };
  }
  if (!input.client.isEnabled) {
    return {
      kind: "disabled",
      message: "Autopilot entitlement reporter is disabled (fail closed)",
    };
  }
  const evidence = mapFacilitatorReceiptToSettleEvidence({
    receipt: input.receipt,
    network: input.network,
    price: input.price,
    payTo: input.payTo,
    resourceUrl: input.resourceUrl,
    resourceId: input.resourceId ?? PRODUCT_RESOURCE_ID,
    requestId: input.requestId,
    paymentPayloadDigest: input.paymentPayloadDigest ?? null,
  });
  return input.client.reportSettle({
    evidence,
    ...(input.deliverable !== undefined
      ? { deliverable: input.deliverable }
      : {}),
  });
}

/**
 * Map MCP session grant settle_ref → Autopilot entitlement report.
 * Uses TA-250 `tx:{hash}` settle_id mapping; refuses malformed settle_ref.
 */
export async function reportSessionSettleEvidence(
  input: SessionSettleReportInput,
): Promise<EntitlementReportResult> {
  if (!input.client.isEnabled) {
    return {
      kind: "disabled",
      message: "Autopilot entitlement reporter is disabled (fail closed)",
    };
  }
  const receipt = receiptFromSessionSettleRef(input.settleRef);
  if (!receipt) {
    return {
      kind: "disabled",
      message: "entitlement report skipped: invalid session settle_ref",
    };
  }
  const path = (() => {
    try {
      if (input.resourceUrl.includes("://")) {
        return new URL(input.resourceUrl).pathname;
      }
    } catch {
      return "";
    }
    return input.resourceUrl.trim();
  })();
  if (
    !path.startsWith("/v1/paid/mcp/") &&
    !path.startsWith("/v1/paid/agent/")
  ) {
    return {
      kind: "disabled",
      message: "entitlement report skipped: not session settle resource",
    };
  }
  const evidence = mapFacilitatorReceiptToSettleEvidence({
    receipt,
    network: input.network,
    price: input.price,
    payTo: input.payTo,
    resourceUrl: input.resourceUrl,
    resourceId: mcpSessionResourceId(input.slug),
    requestId: input.requestId,
    paymentPayloadDigest: input.paymentPayloadDigest ?? null,
    idempotencyKey: input.settleRef,
  });
  const deliverable =
    input.deliverable !== undefined
      ? input.deliverable
      : mcpSessionDeliverable({ slug: input.slug, kind: input.kind });
  return input.client.reportSettle({
    evidence,
    deliverable,
  });
}

/**
 * `onGrantCreated` hook for paid session routes → Autopilot intake.
 * Flag off (`reportEnabled=false`) → `{ ok: true }` (advisory skip).
 * Flag on + client misconfigured/disabled → `{ ok: false }` (PR #76 L2).
 * Flag on + transport/reject failure → `{ ok: false }` so the session
 * handler fail-closes before returning a grant.
 */
export function createSessionGrantEntitlementReporter(options: {
  client: EntitlementClient;
  /**
   * `X402_ENTITLEMENT_REPORT_ENABLED`. When true, a disabled client is treated
   * as misconfiguration (fail closed), not an advisory skip.
   */
  reportEnabled?: boolean;
  network: string;
  payTo: string;
  resourceUrlFor: (input: { kind: PaidRouteKind; slug: string }) => string;
}): (input: {
  settleRef: string;
  payer: string;
  slug: string;
  kind: PaidRouteKind;
  price: string;
  jti: string;
}) => Promise<{ ok: boolean; reason?: string }> {
  return async (input) => {
    const reportEnabled = options.reportEnabled === true;
    if (!reportEnabled) {
      return { ok: true };
    }
    if (!options.client.isEnabled) {
      // PR #76 L2: ENABLED=true but secret/URL/Access missing → fail closed.
      return { ok: false, reason: "entitlement_misconfigured" };
    }
    const requestId = deriveSettleRequestId({
      transaction: input.settleRef.startsWith("tx:")
        ? input.settleRef.slice(3)
        : undefined,
      settleId: input.settleRef,
    });
    try {
      const result = await reportSessionSettleEvidence({
        client: options.client,
        settleRef: input.settleRef,
        network: options.network,
        price: input.price,
        payTo: options.payTo,
        resourceUrl: options.resourceUrlFor({
          kind: input.kind,
          slug: input.slug,
        }),
        slug: input.slug,
        kind: input.kind,
        requestId,
      });
      if (result.kind === "disabled") {
        // Reporting armed but helper refused (bad settle_ref / path) → fail closed.
        return {
          ok: false,
          reason: result.message ?? "entitlement_report_disabled_path",
        };
      }
      if (result.kind === "transport_error" || result.kind === "rejected") {
        return { ok: false, reason: result.message ?? result.kind };
      }
      // granted / replayed / reconcile — intake accepted or queued.
      return { ok: true };
    } catch {
      return { ok: false, reason: "entitlement_report_failed" };
    }
  };
}

export type EntitlementFetchImpl = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Build EntitlementClient from Worker env. Default-off; requires intake URL
 * **and** shared secret when enabled (PR #44 Lead 4 / Autopilot #60). Inject
 * fetchImpl — never call the global network API here.
 * Misconfigured intake URL fails soft to a disabled client (never throws).
 */
export function createEntitlementClientFromEnv(
  env: WorkerEnv,
  fetchImpl: EntitlementFetchImpl,
): EntitlementClient {
  if (!entitlementReportEnabled(env)) {
    return createDisabledEntitlementClient();
  }
  const intakeUrl = entitlementIntakeUrl(env);
  if (!intakeUrl) {
    // Enabled without URL → fail closed (disabled client), not open outbound.
    return createDisabledEntitlementClient();
  }
  const secret = entitlementSharedSecret(env);
  if (!secret) {
    // PR #44 Lead 4: enabled without secret → fail closed (no unsigned posts).
    return createDisabledEntitlementClient();
  }
  const access = entitlementAccessServiceToken(env);
  if (access.kind === "incomplete") {
    // Both-or-neither for Access service token (edge-gateway pattern).
    return createDisabledEntitlementClient();
  }
  try {
    const transport = createHttpEntitlementTransport({
      fetchImpl,
      intakeUrl,
      sharedSecret: secret,
      ...(access.kind === "pair"
        ? {
            accessServiceToken: {
              clientId: access.clientId,
              clientSecret: access.clientSecret,
            },
          }
        : {}),
    });
    return new EntitlementClient({ enabled: true, transport });
  } catch {
    // Disallowed URL / transport construction must not 503 paid routes.
    return createDisabledEntitlementClient();
  }
}

/**
 * Register afterSettle → product entitlement report on the resource server.
 * Hook errors are swallowed (must not AfterSettleAbortError for report fail).
 */
export function attachProductEntitlementReporter(
  resourceServer: x402ResourceServer,
  options: {
    client: EntitlementClient;
    network: string;
    productPrice: string;
    payTo: string;
  },
): void {
  resourceServer.onAfterSettle(async (context) => {
    const serverPath = resolveSettledRequestPath(context.transportContext);
    if (!serverPath || !isProductSettleRequestPath(serverPath)) {
      return;
    }
    const resourceUrl = serverAuthoredProductResourceUrl(
      context.transportContext,
    );
    const result = context.result;
    let paymentPayloadDigest: string | null = null;
    try {
      paymentPayloadDigest = await digestPaymentPayloadMaterial(
        JSON.stringify(context.paymentPayload.payload ?? {}),
      );
    } catch {
      paymentPayloadDigest = null;
    }
    const requestId = deriveSettleRequestId(result);
    try {
      await reportProductSettleEvidence({
        client: options.client,
        receipt: {
          success: result.success,
          transaction: result.transaction,
          settleId: extractSettleIdFromSettleResult(result),
          network: result.network,
          amount: result.amount ?? null,
          // PR #44 Lead 5: omit config payTo from receipt so TA-229
          // prefer-receipt payee still works when facilitator returns one.
        },
        network: options.network,
        price: options.productPrice,
        payTo: options.payTo,
        resourceUrl,
        requestId,
        paymentPayloadDigest,
        // afterSettle has no handler body. Pinned @x402/hono: settle runs only
        // after handler success (>=400 cancels settle). Commit a minimal
        // deliverable for Gate 2 grant→replay (TA-250). Residual: if middleware
        // ordering regresses (#41), this still reports ok without handler body.
        deliverable: {
          resource: PRODUCT_RESOURCE_ID,
          status: "ok",
        },
      });
    } catch {
      // Buyer already settled; entitlement report must not fail the settle closed.
    }
  });
}
