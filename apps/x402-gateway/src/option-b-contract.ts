/**
 * Option B rights-cleared network-overview contract (TA-217).
 *
 * Mirrors `btc-insights-mcp-server` `network_overview_product.py` so Worker
 * HTTP delivery and MCP `get_network_overview` share the same envelope rules.
 * Decision 6: no Hashrate Index–derived fields in paid bodies or public examples.
 */

export const RESOURCE_ID = "btc.network_overview" as const;
export const CAPABILITY_ID = "get_network_overview" as const;
export const PUBLIC_CHAIN_SOURCE = "public-chain" as const;

/** How far ahead of assembly time a producer timestamp may sit (seconds). */
export const SOURCE_TIMESTAMP_MAX_SKEW_SECONDS = 60;

export const DEFAULT_FRESHNESS_LIMIT_SECONDS = 300;

export const DEFAULT_ASSUMPTIONS = [
  "Read-only bounded snapshot.",
  "Paid responses and public examples include only rights-cleared fields.",
] as const;

/** Rights-cleared Option B data keys only (Decision 6 / D3 / D7). */
export const OPTION_B_ALLOWED_DATA_KEYS = new Set([
  "network",
  "block_height",
  "difficulty",
]);

/**
 * HI /network/overview and related field names that must never appear in paid
 * bodies or public examples (D3, D7).
 */
export const HI_FORBIDDEN_FIELD_NAMES = new Set([
  "hashrate",
  "hashrate_eh_s",
  "networkHashrate",
  "networkHashrate7d",
  "networkHashrate30D",
  "networkHashrate1Y",
  "hashrateChange24H",
  "hashprice",
  "hashpriceUsd",
  "marketcap",
  "marketCapUsd",
  "feesBlocks24h",
  "coinbaseRewards24h",
  "nextHalvingCount",
  "nextHalvingDate",
  "estDiffAdj",
  "estDiffAdjDate",
  "blocksToAdj",
  "avgBlockTime",
  "blockTime",
  "blockTime24H",
  "blockReward",
  "blockRewardUsd",
  "blockRewardTotal",
  "networkDiff",
  "networkDifficulty",
  "nextDifficulty",
  "difficultyChange24H",
  "txRateAvg7d",
  "totalBlocks",
]);

export type MeasuredValue = {
  value: number;
  unit: string;
};

export type NetworkOverviewProductData = {
  network: "bitcoin";
  block_height: MeasuredValue;
  difficulty: MeasuredValue;
};

export type NetworkOverviewProductProvenance = {
  source: typeof PUBLIC_CHAIN_SOURCE;
  capability: string;
  /**
   * Producer / observation stamp used for Option B freshness (300s).
   * For live public-chain fetches this is the fetch wall clock — not tip nTime.
   */
  source_timestamp: string;
  freshness_limit_seconds: number;
  observed_at: string;
  /** Tip block nTime when known (honest chain time; not the 300s freshness stamp). */
  tip_timestamp?: string;
};

export type NetworkOverviewEnvelope = {
  resource: typeof RESOURCE_ID;
  status: "ok";
  data: NetworkOverviewProductData;
  provenance: NetworkOverviewProductProvenance;
  assumptions: string[];
};

export type PublicChainOverviewObservation = {
  blockHeight: number;
  difficulty: number;
  /** Observation / freshness stamp (Option B 300s window). */
  sourceTimestamp: Date;
  /** Tip block nTime when known (separate from freshness stamp). */
  tipTimestamp?: Date;
  source?: string;
};

export type OptionBContractErrorCode =
  | "network_overview_unavailable"
  | "network_overview_stale"
  | "network_overview_timestamp_skew"
  | "network_overview_source_invalid"
  | "network_overview_allowlist_violation"
  | "network_overview_hi_fields_blocked";

export type OptionBContractError = {
  code: OptionBContractErrorCode;
  message: string;
};

export type OptionBBuildResult =
  | { ok: true; envelope: NetworkOverviewEnvelope }
  | { ok: false; error: OptionBContractError };

function isFiniteNumber(value: number): boolean {
  return Number.isFinite(value);
}

function toIsoUtc(value: Date): string {
  return value.toISOString();
}

function ageSeconds(sourceTimestamp: Date, now: Date): number {
  return (now.getTime() - sourceTimestamp.getTime()) / 1000;
}

/** Parse an ISO-8601 timestamp; returns null when unparseable. */
export function parseIsoTimestampUtc(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) {
    return null;
  }
  return new Date(ms);
}

/** Collect HI-forbidden field names found anywhere in a JSON-like payload. */
export function collectForbiddenHiFields(payload: unknown): Set<string> {
  const found = new Set<string>();

  const walk = (node: unknown): void => {
    if (node !== null && typeof node === "object") {
      if (Array.isArray(node)) {
        for (const item of node) {
          walk(item);
        }
        return;
      }
      for (const [key, value] of Object.entries(
        node as Record<string, unknown>,
      )) {
        if (HI_FORBIDDEN_FIELD_NAMES.has(key)) {
          found.add(key);
        }
        walk(value);
      }
    }
  };

  walk(payload);
  return found;
}

export function assertNoHiFields(payload: unknown, context = "payload"): void {
  const found = collectForbiddenHiFields(payload);
  if (found.size > 0) {
    const names = [...found].sort().join(", ");
    throw new Error(
      `${context} contains Hashrate Index-derived fields: ${names}`,
    );
  }
}

/**
 * Resolve provenance source.
 * - Observation builder may omit source (`allowDefault`) → `public-chain`.
 * - Envelope validation requires `source === "public-chain"` exactly (TA-228).
 */
function resolveProvenanceSource(
  value: unknown,
  options?: { allowDefault?: boolean },
):
  | { ok: true; source: typeof PUBLIC_CHAIN_SOURCE }
  | { ok: false; error: OptionBContractError } {
  if (options?.allowDefault && (value === undefined || value === "")) {
    return { ok: true, source: PUBLIC_CHAIN_SOURCE };
  }
  if (value !== PUBLIC_CHAIN_SOURCE) {
    return {
      ok: false,
      error: {
        code: "network_overview_source_invalid",
        message: "Network overview provenance source is not rights-cleared.",
      },
    };
  }
  return { ok: true, source: PUBLIC_CHAIN_SOURCE };
}

/**
 * Build the shared Option B envelope or fail closed (no charge).
 * Mirrors BTC Insights `build_network_overview_product`.
 */
export function buildOptionBEnvelope(
  observation: PublicChainOverviewObservation,
  options?: {
    observedAt?: Date;
    freshnessLimitSeconds?: number;
    capability?: string;
  },
): OptionBBuildResult {
  const {
    blockHeight,
    difficulty,
    sourceTimestamp,
    tipTimestamp,
    source: rawSource,
  } = observation;

  if (
    blockHeight < 0 ||
    difficulty <= 0 ||
    !isFiniteNumber(difficulty) ||
    !isFiniteNumber(blockHeight)
  ) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview is unavailable.",
      },
    };
  }

  const sourceResult = resolveProvenanceSource(rawSource, {
    allowDefault: true,
  });
  if (!sourceResult.ok) {
    return sourceResult;
  }

  const assembled = options?.observedAt ?? new Date();
  const freshnessLimit =
    options?.freshnessLimitSeconds ?? DEFAULT_FRESHNESS_LIMIT_SECONDS;
  const capability = options?.capability ?? CAPABILITY_ID;

  const skewSeconds = (sourceTimestamp.getTime() - assembled.getTime()) / 1000;
  if (skewSeconds > SOURCE_TIMESTAMP_MAX_SKEW_SECONDS) {
    return {
      ok: false,
      error: {
        code: "network_overview_timestamp_skew",
        message:
          "Network overview source timestamp is ahead of the server clock.",
      },
    };
  }

  const age = ageSeconds(sourceTimestamp, assembled);
  if (age > freshnessLimit) {
    return {
      ok: false,
      error: {
        code: "network_overview_stale",
        message: "Network overview source data is stale.",
      },
    };
  }

  const data: NetworkOverviewProductData = {
    network: "bitcoin",
    block_height: { value: blockHeight, unit: "blocks" },
    difficulty: { value: difficulty, unit: "dimensionless" },
  };

  const dataKeys = Object.keys(data);
  for (const key of dataKeys) {
    if (!OPTION_B_ALLOWED_DATA_KEYS.has(key)) {
      return {
        ok: false,
        error: {
          code: "network_overview_allowlist_violation",
          message: "Network overview builder produced non-allowlisted fields.",
        },
      };
    }
  }

  const provenance: NetworkOverviewProductProvenance = {
    source: sourceResult.source,
    capability,
    source_timestamp: toIsoUtc(sourceTimestamp),
    freshness_limit_seconds: freshnessLimit,
    observed_at: toIsoUtc(assembled),
  };
  if (tipTimestamp !== undefined) {
    if (!Number.isFinite(tipTimestamp.getTime())) {
      return {
        ok: false,
        error: {
          code: "network_overview_unavailable",
          message: "Network overview tip timestamp is invalid.",
        },
      };
    }
    provenance.tip_timestamp = toIsoUtc(tipTimestamp);
  }

  const envelope: NetworkOverviewEnvelope = {
    resource: RESOURCE_ID,
    status: "ok",
    data,
    provenance,
    assumptions: [...DEFAULT_ASSUMPTIONS],
  };

  const hi = collectForbiddenHiFields(envelope);
  if (hi.size > 0) {
    return {
      ok: false,
      error: {
        code: "network_overview_hi_fields_blocked",
        message:
          "Network overview source included fields that are not rights-cleared.",
      },
    };
  }

  return { ok: true, envelope };
}

/**
 * Validate an already-built envelope against the Option B allowlist contract
 * (units, provenance fields, no HI keys). Does not re-check wall-clock age —
 * use `buildOptionBEnvelope` when freshness must be enforced at assembly time.
 */
export function validateOptionBEnvelope(payload: unknown): OptionBBuildResult {
  if (payload === null || typeof payload !== "object") {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message:
          "Network overview source returned an unexpected payload shape.",
      },
    };
  }

  const hi = collectForbiddenHiFields(payload);
  if (hi.size > 0) {
    return {
      ok: false,
      error: {
        code: "network_overview_hi_fields_blocked",
        message:
          "Network overview source included fields that are not rights-cleared.",
      },
    };
  }

  const body = payload as Record<string, unknown>;
  if (body.resource !== RESOURCE_ID || body.status !== "ok") {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview envelope resource/status is invalid.",
      },
    };
  }

  const data = body.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message:
          "Network overview source is missing required public-chain fields.",
      },
    };
  }

  const dataRecord = data as Record<string, unknown>;
  for (const key of Object.keys(dataRecord)) {
    if (!OPTION_B_ALLOWED_DATA_KEYS.has(key)) {
      return {
        ok: false,
        error: {
          code: "network_overview_allowlist_violation",
          message: "Network overview builder produced non-allowlisted fields.",
        },
      };
    }
  }

  const blockHeight = dataRecord.block_height;
  const difficulty = dataRecord.difficulty;
  if (
    dataRecord.network !== "bitcoin" ||
    blockHeight === null ||
    typeof blockHeight !== "object" ||
    difficulty === null ||
    typeof difficulty !== "object"
  ) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message:
          "Network overview source is missing required public-chain fields.",
      },
    };
  }

  const heightValue = (blockHeight as MeasuredValue).value;
  const heightUnit = (blockHeight as MeasuredValue).unit;
  const diffValue = (difficulty as MeasuredValue).value;
  const diffUnit = (difficulty as MeasuredValue).unit;
  if (
    typeof heightValue !== "number" ||
    heightUnit !== "blocks" ||
    typeof diffValue !== "number" ||
    diffUnit !== "dimensionless" ||
    heightValue < 0 ||
    diffValue <= 0 ||
    !isFiniteNumber(heightValue) ||
    !isFiniteNumber(diffValue)
  ) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message:
          "Network overview source reported unusable public-chain values.",
      },
    };
  }

  const provenance = body.provenance;
  if (
    provenance === null ||
    typeof provenance !== "object" ||
    Array.isArray(provenance)
  ) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview provenance is missing.",
      },
    };
  }

  const prov = provenance as Record<string, unknown>;
  // TA-228 Lead 2: require exact public-chain; no soft default for envelopes.
  const sourceResult = resolveProvenanceSource(prov.source);
  if (!sourceResult.ok) {
    return sourceResult;
  }

  if (
    typeof prov.capability !== "string" ||
    typeof prov.freshness_limit_seconds !== "number" ||
    !isFiniteNumber(prov.freshness_limit_seconds) ||
    prov.freshness_limit_seconds < 0
  ) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview provenance fields are incomplete.",
      },
    };
  }

  const sourceTimestamp = parseIsoTimestampUtc(prov.source_timestamp);
  const observedAt = parseIsoTimestampUtc(prov.observed_at);
  if (sourceTimestamp === null || observedAt === null) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview provenance timestamps are invalid.",
      },
    };
  }

  let tipTimestamp: Date | undefined;
  if (prov.tip_timestamp !== undefined) {
    const parsedTip = parseIsoTimestampUtc(prov.tip_timestamp);
    if (parsedTip === null) {
      return {
        ok: false,
        error: {
          code: "network_overview_unavailable",
          message: "Network overview tip_timestamp is invalid.",
        },
      };
    }
    tipTimestamp = parsedTip;
  }

  if (!Array.isArray(body.assumptions)) {
    return {
      ok: false,
      error: {
        code: "network_overview_unavailable",
        message: "Network overview assumptions are missing.",
      },
    };
  }

  const normalizedProvenance: NetworkOverviewProductProvenance = {
    source: sourceResult.source,
    capability: prov.capability,
    source_timestamp: toIsoUtc(sourceTimestamp),
    freshness_limit_seconds: prov.freshness_limit_seconds,
    observed_at: toIsoUtc(observedAt),
  };
  if (tipTimestamp !== undefined) {
    normalizedProvenance.tip_timestamp = toIsoUtc(tipTimestamp);
  }

  const envelope: NetworkOverviewEnvelope = {
    resource: RESOURCE_ID,
    status: "ok",
    data: {
      network: "bitcoin",
      block_height: { value: heightValue, unit: "blocks" },
      difficulty: { value: diffValue, unit: "dimensionless" },
    },
    provenance: normalizedProvenance,
    assumptions: body.assumptions.map(String),
  };

  return { ok: true, envelope };
}
