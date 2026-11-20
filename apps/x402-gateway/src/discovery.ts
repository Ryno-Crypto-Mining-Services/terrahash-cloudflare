/**
 * Bazaar discovery metadata — single source of truth for route descriptions
 * and `extensions.bazaar` declarations used by CDP Path B.
 *
 * Indexing still requires a real settled payment through the CDP facilitator
 * after public deploy; declaring metadata alone does not establish Milestone B.
 */

import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import {
  PAID_PING_PATH,
  PAID_PING_ROUTE,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
  type Caip2Network,
} from "./env";

/**
 * `@x402/extensions@2.31.0` `DeclareDiscoveryExtensionInput` omits `method`
 * via DistributiveOmit even though runtime + CDP docs require it for HTTP
 * routes. Keep an explicit local input and cast at the SDK boundary.
 */
type HttpDiscoveryDeclaration = {
  method: "GET";
  output: { example: Record<string, unknown> };
};

function declareHttpGetDiscovery(config: HttpDiscoveryDeclaration) {
  return declareDiscoveryExtension(
    config as unknown as Parameters<typeof declareDiscoveryExtension>[0],
  );
}

/** Keep descriptions descriptive (not instructional) for Bazaar content policy. */
export const PAID_PING_DESCRIPTION =
  "TerraHash Autopilot diagnostic paid ping over x402 exact USDC on Base via the CDP facilitator.";

export const PAID_PRODUCT_DESCRIPTION =
  "TerraHash Bitcoin network overview snapshot via x402 exact USDC. Bounded rights-cleared read-only metrics with provenance fields.";

export const PAID_PING_OUTPUT_EXAMPLE = {
  status: "ok",
  service: "x402-gateway",
  path: PAID_PING_PATH,
  settle: "cdp",
  note: "Payment verified and settled via Coinbase CDP facilitator",
} as const;

/**
 * Option B (license-safe) public product example — no Hashrate Index–derived
 * fields. Aligned with BTC Insights `public_example_network_overview.json`
 * (TA-212 / TA-217). Settle registration stays off until D1–D7 + TA-221.
 *
 * Keep `source_timestamp` / `freshness_limit_seconds` literal here — config
 * validators scan this file for Option B provenance fields.
 */
export const PAID_PRODUCT_OUTPUT_EXAMPLE = {
  resource: "btc.network_overview",
  status: "ok",
  data: {
    network: "bitcoin",
    block_height: { value: 927412, unit: "blocks" },
    difficulty: { value: 102_000_000_000_000.0, unit: "dimensionless" },
  },
  provenance: {
    source: "public-chain",
    capability: "get_network_overview",
    source_timestamp: "2026-11-18T12:00:00.000Z",
    freshness_limit_seconds: 300,
    observed_at: "2026-11-18T12:00:05.000Z",
  },
  assumptions: [
    "Read-only bounded snapshot.",
    "Paid responses and public examples include only rights-cleared fields.",
  ],
} as const;

export function paidPingBazaarExtensions() {
  return declareHttpGetDiscovery({
    method: "GET",
    output: {
      example: { ...PAID_PING_OUTPUT_EXAMPLE },
    },
  });
}

export function paidProductBazaarExtensions() {
  return declareHttpGetDiscovery({
    method: "GET",
    output: {
      example: { ...PAID_PRODUCT_OUTPUT_EXAMPLE },
    },
  });
}

export type PaidRouteAccepts = {
  scheme: "exact";
  price: string;
  network: Caip2Network;
  payTo: `0x${string}`;
};

export function buildPaidPingRouteConfig(accepts: PaidRouteAccepts) {
  return {
    [PAID_PING_ROUTE]: {
      accepts,
      description: PAID_PING_DESCRIPTION,
      mimeType: "application/json",
      extensions: paidPingBazaarExtensions(),
    },
  };
}

/**
 * Proposed product route config for docs/fixtures. Not registered for settlement
 * until an approved origin delivery contract exists (`productDeliveryReady`).
 */
export function buildPaidProductRouteConfig(accepts: PaidRouteAccepts) {
  return {
    [PAID_PRODUCT_ROUTE]: {
      accepts,
      description: PAID_PRODUCT_DESCRIPTION,
      mimeType: "application/json",
      extensions: paidProductBazaarExtensions(),
    },
  };
}

export const DISCOVERY_PATHS = {
  ping: PAID_PING_PATH,
  product: PAID_PRODUCT_PATH,
} as const;
