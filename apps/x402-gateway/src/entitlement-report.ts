/**
 * Gate 2 (F-02 / TA-243): after CDP product settle → Autopilot entitlement report.
 *
 * Wires `x402ResourceServer.onAfterSettle` to the default-off EntitlementClient.
 * Live reporting stays fail-closed (`X402_ENTITLEMENT_REPORT_ENABLED=false`).
 * Report failures must not abort an on-chain-successful settle (buyer already paid).
 *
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
  entitlementIntakeUrl,
  entitlementReportEnabled,
  entitlementSharedSecret,
  PAID_PRODUCT_PATH,
  type WorkerEnv,
} from "./env";
import {
  digestPaymentPayloadMaterial,
  mapFacilitatorReceiptToSettleEvidence,
  type FacilitatorSettleReceipt,
} from "./settle-evidence-mapper";

export const PRODUCT_RESOURCE_ID = "btc.network_overview";

export type ProductSettleReportInput = {
  client: EntitlementClient;
  receipt: FacilitatorSettleReceipt;
  network: string;
  price: string;
  payTo: string;
  resourceUrl: string;
  resourceId?: string;
  requestId: string;
  deliverable?: Record<string, unknown> | null;
  paymentPayloadDigest?: string | null;
};

/**
 * True when the settled resource is the Option B product path (not ping).
 */
export function isProductSettleResourceUrl(resourceUrl: string): boolean {
  try {
    const path = new URL(resourceUrl).pathname;
    return path === PAID_PRODUCT_PATH;
  } catch {
    return resourceUrl.includes(PAID_PRODUCT_PATH);
  }
}

/**
 * Pull facilitator settle id from loose CDP / mock receipt shapes.
 * Never invent from tx hash (Autopilot dual payment_id rule).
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
 * Map mocked/live settle receipt → Autopilot wire → entitlement report.
 * Offline Gate 2 entry point (D4/D5/D6). Skips non-product resources.
 */
export async function reportProductSettleEvidence(
  input: ProductSettleReportInput,
): Promise<EntitlementReportResult> {
  if (!isProductSettleResourceUrl(input.resourceUrl)) {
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

export type EntitlementFetchImpl = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Build EntitlementClient from Worker env. Default-off; requires intake URL
 * when enabled. Inject fetchImpl — never call the global network API here.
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
  const transport = createHttpEntitlementTransport({
    fetchImpl,
    intakeUrl,
    ...(secret.length > 0 ? { sharedSecret: secret } : {}),
  });
  return new EntitlementClient({ enabled: true, transport });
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
    const resourceUrl = context.paymentPayload.resource?.url ?? "";
    if (!isProductSettleResourceUrl(resourceUrl)) {
      return;
    }
    const result = context.result;
    let paymentPayloadDigest: string | null = null;
    try {
      paymentPayloadDigest = await digestPaymentPayloadMaterial(
        JSON.stringify(context.paymentPayload.payload ?? {}),
      );
    } catch {
      paymentPayloadDigest = null;
    }
    const requestId =
      (typeof context.paymentPayload.payload?.requestId === "string"
        ? context.paymentPayload.payload.requestId
        : null) ||
      (typeof context.paymentPayload.payload?.request_id === "string"
        ? context.paymentPayload.payload.request_id
        : null) ||
      `settle-${result.transaction || "unknown"}`;
    try {
      await reportProductSettleEvidence({
        client: options.client,
        receipt: {
          success: result.success,
          transaction: result.transaction,
          settleId: extractSettleIdFromSettleResult(result),
          network: result.network,
          amount: result.amount ?? null,
          payTo: options.payTo,
        },
        network: options.network,
        price: options.productPrice,
        payTo: options.payTo,
        resourceUrl,
        requestId: String(requestId),
        paymentPayloadDigest,
      });
    } catch {
      // Buyer already settled; entitlement report must not fail the settle closed.
    }
  });
}
