/**
 * Vendored Option B fixtures from btc-insights-mcp-server
 * `src/btc_insights_mcp_server/fixtures/product/` (TA-212 / TA-217).
 *
 * Kept as TypeScript constants so the Worker bundle needs no JSON import
 * path. JSON copies under `fixtures/product/` stay for human diff / CI.
 */

import type { NetworkOverviewEnvelope } from "./option-b-contract";
import {
  DEFAULT_ASSUMPTIONS,
  DEFAULT_FRESHNESS_LIMIT_SECONDS,
} from "./option-b-contract";

/** Paid HTTP delivery fixture (offline/mocked Option B path). */
export const PAID_NETWORK_OVERVIEW_FIXTURE: NetworkOverviewEnvelope = {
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
    freshness_limit_seconds: DEFAULT_FRESHNESS_LIMIT_SECONDS,
    observed_at: "2026-11-18T12:00:05.000Z",
  },
  assumptions: [...DEFAULT_ASSUMPTIONS],
};

/** Public / Bazaar example — same rights-cleared field set (D3). */
export const PUBLIC_EXAMPLE_NETWORK_OVERVIEW_FIXTURE: NetworkOverviewEnvelope =
  {
    ...PAID_NETWORK_OVERVIEW_FIXTURE,
    data: { ...PAID_NETWORK_OVERVIEW_FIXTURE.data },
    provenance: { ...PAID_NETWORK_OVERVIEW_FIXTURE.provenance },
    assumptions: [...PAID_NETWORK_OVERVIEW_FIXTURE.assumptions],
  };
