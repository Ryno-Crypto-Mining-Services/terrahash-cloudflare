/**
 * Option B network-overview delivery stub (TA-214 / D2).
 *
 * BTC Insights owns the real shared builder (TA-212). Until that lands, this
 * Worker may stub delivery. Stale or unavailable snapshots must fail closed
 * with HTTP ≥400 so `@x402/hono` cancels settle (no charge).
 *
 * This module does not register settlement, mint MG JWTs, or keep a ledger.
 */

import { PAID_PRODUCT_OUTPUT_EXAMPLE } from "./discovery";

export type NetworkOverviewEnvelope = typeof PAID_PRODUCT_OUTPUT_EXAMPLE;

export type DeliveryFreshness =
  | { kind: "fresh"; envelope: NetworkOverviewEnvelope }
  | { kind: "stale"; reason: string; ageSeconds: number; limitSeconds: number }
  | { kind: "unavailable"; reason: string };

/** Fixed client-facing copy — never echo upstream/internal reasons. */
export const PUBLIC_STALE_MESSAGE =
  "Upstream overview snapshot is stale." as const;
export const PUBLIC_UNAVAILABLE_MESSAGE =
  "Upstream overview is unavailable." as const;

export type ProductDeliveryFailure = {
  ok: false;
  status: 503 | 502;
  error: "upstream_stale" | "upstream_unavailable";
  /** Safe fixed public message for HTTP responses. */
  message: string;
  /**
   * Operator/debug detail (e.g. upstream connect errors). Never include in
   * client-facing JSON bodies.
   */
  detail?: string;
  resource: "btc.network_overview";
};

export type ProductDeliverySuccess = {
  ok: true;
  status: 200;
  body: NetworkOverviewEnvelope;
};

export type ProductDeliveryResult =
  ProductDeliverySuccess | ProductDeliveryFailure;

/** Default freshness limit for Option B stub until BTC Insights builder lands. */
export const DEFAULT_FRESHNESS_LIMIT_SECONDS = 300;

/**
 * Stub provider used until TA-212 shared builder is wired (TA-217).
 * Defaults to unavailable so product settle registration must stay off.
 */
export type OverviewDeliveryStub = {
  mode: "unavailable" | "stale" | "fresh";
  /** When mode is fresh/stale, optional observed age for freshness checks. */
  ageSeconds?: number;
  freshnessLimitSeconds?: number;
  envelope?: NetworkOverviewEnvelope;
  /** Internal/operator reason only — never returned in public HTTP bodies. */
  reason?: string;
};

export function evaluateOverviewDelivery(
  stub: OverviewDeliveryStub = { mode: "unavailable" },
): DeliveryFreshness {
  const limit = stub.freshnessLimitSeconds ?? DEFAULT_FRESHNESS_LIMIT_SECONDS;

  switch (stub.mode) {
    case "unavailable":
      return {
        kind: "unavailable",
        reason:
          stub.reason ??
          "Option B overview delivery is not ready (BTC Insights builder pending).",
      };
    case "stale": {
      const ageSeconds = stub.ageSeconds ?? limit + 1;
      return {
        kind: "stale",
        reason:
          stub.reason ?? "Option B overview snapshot exceeds freshness limit.",
        ageSeconds,
        limitSeconds: limit,
      };
    }
    case "fresh": {
      // Enforce age even when callers label the stub "fresh" (TA-225 Lead 1).
      // Once TA-217 wires the real builder, over-age snapshots must not settle.
      if (stub.ageSeconds !== undefined && stub.ageSeconds > limit) {
        return {
          kind: "stale",
          reason:
            stub.reason ??
            `Option B overview age ${stub.ageSeconds}s exceeds limit ${limit}s.`,
          ageSeconds: stub.ageSeconds,
          limitSeconds: limit,
        };
      }
      return {
        kind: "fresh",
        envelope:
          stub.envelope ??
          ({
            ...PAID_PRODUCT_OUTPUT_EXAMPLE,
            provenance: {
              ...PAID_PRODUCT_OUTPUT_EXAMPLE.provenance,
              freshness_limit_seconds: limit,
            },
          } as NetworkOverviewEnvelope),
      };
    }
    default: {
      const _exhaustive: never = stub.mode;
      return _exhaustive;
    }
  }
}

/**
 * Map delivery freshness to an HTTP result.
 * Stale/unavailable → ≥400 so payment middleware cancels settle.
 * Public `message` is fixed; internal `reason` stays in `detail` only.
 */
export function toProductDeliveryResult(
  freshness: DeliveryFreshness,
): ProductDeliveryResult {
  switch (freshness.kind) {
    case "fresh":
      return { ok: true, status: 200, body: freshness.envelope };
    case "stale":
      return {
        ok: false,
        status: 503,
        error: "upstream_stale",
        message: PUBLIC_STALE_MESSAGE,
        detail: freshness.reason,
        resource: "btc.network_overview",
      };
    case "unavailable":
      return {
        ok: false,
        status: 503,
        error: "upstream_unavailable",
        message: PUBLIC_UNAVAILABLE_MESSAGE,
        detail: freshness.reason,
        resource: "btc.network_overview",
      };
    default: {
      const _exhaustive: never = freshness;
      return _exhaustive;
    }
  }
}

/** Resolve stub → HTTP delivery result (fail-closed by default). */
export function resolveProductDelivery(
  stub?: OverviewDeliveryStub,
): ProductDeliveryResult {
  return toProductDeliveryResult(evaluateOverviewDelivery(stub));
}

/**
 * True when the result must cancel settlement (handler status ≥400).
 * Used by D2 tests and future middleware-registered handlers.
 */
export function cancelsSettlement(result: ProductDeliveryResult): boolean {
  return result.status >= 400;
}
