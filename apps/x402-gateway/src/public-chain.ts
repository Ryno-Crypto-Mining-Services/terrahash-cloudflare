/**
 * Live Option B public-chain observation (TA-221).
 *
 * Fetches tip height + difficulty from an allowlisted public explorer.
 * Never returns HI-derived fields. Fail closed on any parse/network error so
 * payment middleware can cancel settle (handler ≥400).
 *
 * Option B observation freshness (300s) uses the **fetch wall clock** as
 * `sourceTimestamp` — tip nTime is routinely older than 300s (~10m blocks), so
 * using nTime alone would 503-after-verify on ordinary tips.
 *
 * Tip nTime is still enforced with a separate max age (~2h) and reported
 * honestly as `tipTimestamp` / envelope `provenance.tip_timestamp`.
 */

import type { PublicChainOverviewObservation } from "./option-b-contract";

/** Allowlisted Blockstream Esplora tip listing (height + difficulty + time). */
export const DEFAULT_PUBLIC_CHAIN_BLOCKS_URL =
  "https://blockstream.info/api/blocks" as const;

const ALLOWED_PUBLIC_CHAIN_HOSTS = new Set(["blockstream.info"]);

/** Bound outbound tip fetch so a hung explorer cannot stall settle cancellation. */
export const PUBLIC_CHAIN_FETCH_TIMEOUT_MS = 10_000;

/**
 * Max age of tip block nTime vs observation wall clock. Ordinary tips (~10m)
 * pass; day-old tips fail closed before settle registration delivers.
 */
export const MAX_TIP_AGE_SECONDS = 2 * 60 * 60;

/**
 * How far tip nTime may sit ahead of the observation clock.
 * Matches Bitcoin consensus MEDIANtime-past / future-drift allowance (~2h).
 * Do not reuse Option B `SOURCE_TIMESTAMP_MAX_SKEW_SECONDS` (60s) — that bound
 * is for producer wall clocks, not chain nTime.
 */
export const MAX_TIP_FUTURE_SKEW_SECONDS = MAX_TIP_AGE_SECONDS;

export type PublicChainFetchResult =
  | { ok: true; observation: PublicChainOverviewObservation }
  | { ok: false; reason: string };

type TipBlock = {
  height: number;
  difficulty: number;
  timestamp: number;
};

function isAllowedPublicChainUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.port !== "" && parsed.port !== "443") {
      return false;
    }
    if (parsed.search !== "" || parsed.hash !== "") {
      return false;
    }
    return ALLOWED_PUBLIC_CHAIN_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function parseTipBlock(body: unknown): TipBlock | null {
  if (!Array.isArray(body) || body.length === 0) {
    return null;
  }
  const tip = body[0];
  if (tip === null || typeof tip !== "object") {
    return null;
  }
  const record = tip as Record<string, unknown>;
  const height = record.height;
  const difficulty = record.difficulty;
  const timestamp = record.timestamp;
  if (typeof height !== "number" || !Number.isInteger(height) || height < 0) {
    return null;
  }
  if (
    typeof difficulty !== "number" ||
    !Number.isFinite(difficulty) ||
    difficulty <= 0
  ) {
    return null;
  }
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
    return null;
  }
  return { height, difficulty, timestamp };
}

/**
 * Fetch a rights-cleared public-chain observation for Option B delivery.
 * Callers must map failures to upstream_unavailable (≥400 / cancel settle).
 */
export async function fetchPublicChainObservation(options?: {
  blocksUrl?: string;
  fetchImpl?: typeof fetch;
  /** Wall clock when the observation is assembled (defaults to now). */
  observedAt?: Date;
  /** Override tip-age bound (seconds); defaults to MAX_TIP_AGE_SECONDS. */
  maxTipAgeSeconds?: number;
  /** Override future tip skew (seconds); defaults to MAX_TIP_FUTURE_SKEW_SECONDS. */
  maxTipFutureSkewSeconds?: number;
}): Promise<PublicChainFetchResult> {
  const blocksUrl = options?.blocksUrl ?? DEFAULT_PUBLIC_CHAIN_BLOCKS_URL;
  if (!isAllowedPublicChainUrl(blocksUrl)) {
    return {
      ok: false,
      reason: "Public-chain overview URL is not on the allowlist.",
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(blocksUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(PUBLIC_CHAIN_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      reason: "Public-chain overview request failed.",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      reason: `Public-chain overview HTTP ${response.status}.`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      reason: "Public-chain overview body is not JSON.",
    };
  }

  const tip = parseTipBlock(body);
  if (tip === null) {
    return {
      ok: false,
      reason: "Public-chain overview tip is missing height/difficulty.",
    };
  }

  const tipNTime = new Date(tip.timestamp * 1000);
  if (!Number.isFinite(tipNTime.getTime())) {
    return {
      ok: false,
      reason: "Public-chain overview tip timestamp is invalid.",
    };
  }

  const observedAt = options?.observedAt ?? new Date();
  if (!Number.isFinite(observedAt.getTime())) {
    return {
      ok: false,
      reason: "Public-chain overview observation clock is invalid.",
    };
  }

  const tipAgeSeconds = (observedAt.getTime() - tipNTime.getTime()) / 1000;
  const maxTipAge = options?.maxTipAgeSeconds ?? MAX_TIP_AGE_SECONDS;
  if (tipAgeSeconds > maxTipAge) {
    return {
      ok: false,
      reason: `Public-chain tip nTime age ${Math.floor(tipAgeSeconds)}s exceeds max ${maxTipAge}s.`,
    };
  }

  const tipSkewSeconds = (tipNTime.getTime() - observedAt.getTime()) / 1000;
  const maxTipFutureSkew =
    options?.maxTipFutureSkewSeconds ?? MAX_TIP_FUTURE_SKEW_SECONDS;
  if (tipSkewSeconds > maxTipFutureSkew) {
    return {
      ok: false,
      reason: `Public-chain tip nTime is ${Math.floor(tipSkewSeconds)}s ahead of observation (max ${maxTipFutureSkew}s).`,
    };
  }

  // Option B 300s freshness uses observation wall clock; tip nTime is reported
  // separately so ordinary ~10m tips do not 503-after-verify.
  return {
    ok: true,
    observation: {
      blockHeight: tip.height,
      difficulty: tip.difficulty,
      sourceTimestamp: observedAt,
      tipTimestamp: tipNTime,
    },
  };
}
