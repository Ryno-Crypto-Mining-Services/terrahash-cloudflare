/**
 * Option B network-overview delivery (TA-214 / TA-217).
 *
 * BTC Insights owns the shared builder (`network_overview_product.py`).
 * This Worker validates the same envelope contract and serves an offline /
 * mocked rights-cleared path. Stale or unavailable snapshots must fail closed
 * with HTTP ≥400 so `@x402/hono` cancels settle (no charge).
 *
 * Live settle registration stays off until D1–D7 + TA-221.
 * This module does not mint MG JWTs or keep a ledger.
 */

import {
  buildOptionBEnvelope,
  DEFAULT_FRESHNESS_LIMIT_SECONDS,
  parseIsoTimestampUtc,
  PUBLIC_CHAIN_SOURCE,
  validateOptionBEnvelope,
  type NetworkOverviewEnvelope,
  type OptionBContractErrorCode,
  type PublicChainOverviewObservation,
} from "./option-b-contract";
import { PAID_NETWORK_OVERVIEW_FIXTURE } from "./option-b-fixtures";

export type { NetworkOverviewEnvelope };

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

export { DEFAULT_FRESHNESS_LIMIT_SECONDS };

/**
 * Delivery input for offline/mocked Option B wiring (TA-217 / TA-228).
 *
 * - `unavailable` / `stale`: fail closed (≥400, cancel settle)
 * - `fresh`: validate envelope then re-check wall-clock age via builder
 * - `observation`: rebuild via shared Option B contract (freshness enforced)
 */
export type OverviewDeliveryStub = {
  mode: "unavailable" | "stale" | "fresh" | "observation";
  /** When mode is fresh/stale, optional observed age for freshness checks. */
  ageSeconds?: number;
  freshnessLimitSeconds?: number;
  envelope?: NetworkOverviewEnvelope;
  /**
   * When mode is `observation`, build the Option B envelope from this
   * public-chain observation (BTC Insights builder semantics).
   */
  observation?: PublicChainOverviewObservation;
  /** Assembly clock for freshness (defaults to now). */
  observedAt?: Date;
  /** Internal/operator reason only — never returned in public HTTP bodies. */
  reason?: string;
};

function mapContractErrorToFreshness(
  code: OptionBContractErrorCode,
  message: string,
  limitSeconds: number,
): DeliveryFreshness {
  switch (code) {
    case "network_overview_stale":
      return {
        kind: "stale",
        reason: message,
        ageSeconds: limitSeconds + 1,
        limitSeconds,
      };
    case "network_overview_timestamp_skew":
    case "network_overview_unavailable":
    case "network_overview_source_invalid":
    case "network_overview_allowlist_violation":
    case "network_overview_hi_fields_blocked":
      return { kind: "unavailable", reason: message };
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

/**
 * Resolve Option B delivery. Default is unavailable so product settle
 * registration must stay off on the live Worker.
 */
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
          "Option B overview delivery is not ready (offline path unset).",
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

      const candidate = stub.envelope ?? PAID_NETWORK_OVERVIEW_FIXTURE;
      const validated = validateOptionBEnvelope(candidate);
      if (!validated.ok) {
        return mapContractErrorToFreshness(
          validated.error.code,
          validated.error.message,
          limit,
        );
      }

      // TA-228 Lead 1: re-check wall-clock age via builder (do not trust
      // caller-labeled "fresh" or overwrite freshness_limit alone).
      const sourceTs = parseIsoTimestampUtc(
        validated.envelope.provenance.source_timestamp,
      );
      if (sourceTs === null) {
        return {
          kind: "unavailable",
          reason: "Option B overview source_timestamp is invalid.",
        };
      }
      const built = buildOptionBEnvelope(
        {
          blockHeight: validated.envelope.data.block_height.value,
          difficulty: validated.envelope.data.difficulty.value,
          sourceTimestamp: sourceTs,
          source: validated.envelope.provenance.source,
        },
        {
          observedAt: stub.observedAt ?? new Date(),
          freshnessLimitSeconds: limit,
          capability: validated.envelope.provenance.capability,
        },
      );
      if (!built.ok) {
        return mapContractErrorToFreshness(
          built.error.code,
          built.error.message,
          limit,
        );
      }
      return { kind: "fresh", envelope: built.envelope };
    }
    case "observation": {
      if (!stub.observation) {
        return {
          kind: "unavailable",
          reason:
            stub.reason ??
            "Option B observation delivery requires a public-chain observation.",
        };
      }
      const built = buildOptionBEnvelope(stub.observation, {
        observedAt: stub.observedAt,
        freshnessLimitSeconds: limit,
      });
      if (!built.ok) {
        return mapContractErrorToFreshness(
          built.error.code,
          built.error.message,
          limit,
        );
      }
      return { kind: "fresh", envelope: built.envelope };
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
 * Offline/mocked Option B path: rebuild rights-cleared envelope from fixture
 * metrics with the current clock (D1 / D3 / D7). Static fixture stamps are
 * not trusted for freshness (TA-228 Lead 1). Does not open settle registration.
 */
export function resolveOptionBFixtureDelivery(options?: {
  freshnessLimitSeconds?: number;
  now?: Date;
}): ProductDeliveryResult {
  const now = options?.now ?? new Date();
  const sourceTimestamp = new Date(now.getTime() - 5_000);
  return resolveProductDelivery({
    mode: "observation",
    observation: {
      blockHeight: PAID_NETWORK_OVERVIEW_FIXTURE.data.block_height.value,
      difficulty: PAID_NETWORK_OVERVIEW_FIXTURE.data.difficulty.value,
      sourceTimestamp,
      source: PUBLIC_CHAIN_SOURCE,
    },
    observedAt: now,
    freshnessLimitSeconds:
      options?.freshnessLimitSeconds ?? DEFAULT_FRESHNESS_LIMIT_SECONDS,
  });
}

/**
 * True when the result must cancel settlement (handler status ≥400).
 * Used by D2 tests and future middleware-registered handlers.
 */
export function cancelsSettlement(result: ProductDeliveryResult): boolean {
  return result.status >= 400;
}
