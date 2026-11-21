/**
 * Live Option B public-chain observation (TA-221).
 *
 * Fetches tip height + difficulty from an allowlisted public explorer.
 * Never returns HI-derived fields. Fail closed on any parse/network error so
 * payment middleware can cancel settle (handler ≥400).
 *
 * Freshness provenance uses the **observation/fetch wall clock**, not block
 * nTime. Bitcoin tip nTime is routinely older than the Option B 300s freshness
 * window (~10m block interval), so using nTime as `sourceTimestamp` would make
 * ordinary tips fail closed after verify (settle cancelled).
 */

import type { PublicChainOverviewObservation } from "./option-b-contract";

/** Allowlisted Blockstream Esplora tip listing (height + difficulty + time). */
export const DEFAULT_PUBLIC_CHAIN_BLOCKS_URL =
  "https://blockstream.info/api/blocks" as const;

const ALLOWED_PUBLIC_CHAIN_HOSTS = new Set(["blockstream.info"]);

/** Bound outbound tip fetch so a hung explorer cannot stall settle cancellation. */
export const PUBLIC_CHAIN_FETCH_TIMEOUT_MS = 10_000;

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

  // Tip nTime is validated as present/parseable but is NOT used for Option B
  // freshness — ordinary tips are often older than DEFAULT_FRESHNESS_LIMIT_SECONDS.
  const tipNTime = new Date(tip.timestamp * 1000);
  if (!Number.isFinite(tipNTime.getTime())) {
    return {
      ok: false,
      reason: "Public-chain overview tip timestamp is invalid.",
    };
  }

  const sourceTimestamp = options?.observedAt ?? new Date();
  if (!Number.isFinite(sourceTimestamp.getTime())) {
    return {
      ok: false,
      reason: "Public-chain overview observation clock is invalid.",
    };
  }

  return {
    ok: true,
    observation: {
      blockHeight: tip.height,
      difficulty: tip.difficulty,
      sourceTimestamp,
    },
  };
}
