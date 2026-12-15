/**
 * Bazaar discovery metadata — single source of truth for route descriptions
 * and `extensions.bazaar` declarations used by CDP Path B.
 *
 * Diagnostic `GET /v1/paid/ping` stays payable and omits `extensions`.
 * CDP catalogs a resource when a settled payload echoes `extensions.bazaar`.
 * The v2 bazaar object has no spec `discoverable` flag (that field fails
 * validation), so omission is how this Worker marks the ping non-discoverable.
 *
 * Indexing still requires a real settled payment through the CDP facilitator
 * after public deploy; declaring metadata alone does not establish Milestone B.
 */

import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { btcInsightsToolByName } from "./btc-insights-tools";
import {
  PAID_PING_PATH,
  PAID_PING_ROUTE,
  PAID_PRODUCT_PATH,
  PAID_PRODUCT_ROUTE,
  type Caip2Network,
} from "./env";
import { paidMcpMeteringSentence } from "./tool-metering";

/**
 * `@x402/extensions@2.33.0` `DeclareDiscoveryExtensionInput` omits `method`
 * via DistributiveOmit even though runtime + CDP docs require it for HTTP
 * routes. Keep an explicit local input and cast at the SDK boundary.
 */
type HttpGetDiscoveryDeclaration = {
  method: "GET";
  output: { example: Record<string, unknown> };
};

function declareHttpGetDiscovery(config: HttpGetDiscoveryDeclaration) {
  return declareDiscoveryExtension(
    config as unknown as Parameters<typeof declareDiscoveryExtension>[0],
  );
}

/** Keep descriptions descriptive (not instructional) for Bazaar content policy. */
export const PAID_PING_DESCRIPTION =
  "TerraHash Autopilot diagnostic paid ping over x402 exact USDC on Base via the CDP facilitator.";

export const PAID_PRODUCT_DESCRIPTION =
  "TerraHash Bitcoin network overview snapshot via x402 exact USDC. Bounded rights-cleared read-only metrics with provenance fields.";

/**
 * Paid MCP session sale (`POST /v1/paid/mcp/btc-insights`).
 * Bazaar uses the MCP discovery extension from the synced tool artifact.
 * Catalog key is (`<session-url>?tool=<toolName>`, toolName). The query
 * is on the request line, so the Worker and the CDP indexer both see it.
 * The live transport stays POST on the session path; `initialize` and
 * `tools/list` still answer on the bare path.
 */
export function paidMcpBtcInsightsDescription(): string {
  return (
    "$0.01 USDC buys a 1-hour session of 10 tool calls ($0.001 per successful call). " +
    `${paidMcpMeteringSentence()} ` +
    "Free tools/list on this path publishes every allowlisted input schema."
  );
}

/** Default description captured for tests that do not override metering. */
export const PAID_MCP_BTC_INSIGHTS_DESCRIPTION =
  paidMcpBtcInsightsDescription();

/** 402 JSON / PAYMENT-REQUIRED description for a paid session row. */
export function paidRouteSessionDescription(row: {
  kind: string;
  slug: string;
}): string {
  if (row.kind === "mcp" && row.slug === "btc-insights") {
    return paidMcpBtcInsightsDescription();
  }
  return `Session access to ${row.kind}/${row.slug}`;
}

/**
 * Fallback catalog tool when the unpaid body does not name an allowlisted
 * tool (empty or unparseable probes). Schema and example come from the
 * synced artifact, not a hand-written copy.
 */
export const PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL =
  "get_network_hashrate" as const;

/**
 * Legacy seller identifier still accepted on in-flight payments.
 * New 402 challenges advertise {@link paidMcpToolResourceUrl} instead.
 */
export const PAID_MCP_TOOL_RESOURCE_PREFIX = "mcp://tool/";

const MCP_TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;

/** Query key that makes each tool a distinct resource the server can see. */
export const PAID_MCP_TOOL_QUERY_PARAM = "tool";

/**
 * Public HTTPS catalog URL for one tool. `sessionResourceUrl` is the
 * request-derived session transport (origin + route). Any incoming query
 * or fragment is dropped. The tool is `?tool=<name>` so URL normalizers
 * that strip fragments still keep a distinct resource.
 */
export function paidMcpToolResourceUrl(
  sessionResourceUrl: string,
  toolName: string,
): string {
  const parsed = new URL(sessionResourceUrl);
  parsed.search = "";
  parsed.hash = "";
  parsed.searchParams.set(PAID_MCP_TOOL_QUERY_PARAM, toolName);
  return parsed.toString();
}

/** Exact `mcp://tool/<name>` with no userinfo, query, or extra path. */
export function paidMcpToolNameFromResourceUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed.startsWith(PAID_MCP_TOOL_RESOURCE_PREFIX)) {
    return null;
  }
  const name = trimmed.slice(PAID_MCP_TOOL_RESOURCE_PREFIX.length);
  if (
    name.includes("/") ||
    name.includes("?") ||
    name.includes("#") ||
    name.includes("@")
  ) {
    return null;
  }
  if (!MCP_TOOL_NAME_RE.test(name)) {
    return null;
  }
  return name;
}

/**
 * `?tool=<name>` when that is the only query parameter and the name matches
 * the catalog pattern. A fragment beside the query is ambiguous and rejected.
 * Callers still accept a legacy fragment-only URL separately.
 */
function toolNameFromExactQuery(parsed: URL): string | null {
  if (parsed.hash !== "" || parsed.username || parsed.password) {
    return null;
  }
  const params = [...parsed.searchParams.keys()];
  if (params.length !== 1 || params[0] !== PAID_MCP_TOOL_QUERY_PARAM) {
    return null;
  }
  const name = parsed.searchParams.get(PAID_MCP_TOOL_QUERY_PARAM);
  if (!name || !MCP_TOOL_NAME_RE.test(name)) {
    return null;
  }
  if (parsed.search !== `?${PAID_MCP_TOOL_QUERY_PARAM}=${name}`) {
    return null;
  }
  return name;
}

/**
 * Tool name from a catalog resource URL.
 * Accepts `?tool=<name>`, the legacy https fragment, and `mcp://tool/<name>`.
 * A query is preferred when present. Callers use this for payment payloads
 * that copied `resource.url` and for the request URL the indexer POSTs.
 */
export function paidMcpToolNameFromCatalogUrl(url: string): string | null {
  const fromScheme = paidMcpToolNameFromResourceUrl(url);
  if (fromScheme) {
    return fromScheme;
  }
  try {
    const parsed = new URL(url);
    if (parsed.search !== "") {
      return toolNameFromExactQuery(parsed);
    }
    const hash = parsed.hash;
    if (!hash.startsWith("#") || hash.length < 2) {
      return null;
    }
    const name = decodeURIComponent(hash.slice(1));
    if (!MCP_TOOL_NAME_RE.test(name)) {
      return null;
    }
    return name;
  } catch {
    return null;
  }
}

export type PaidMcpToolQuery = {
  present: boolean;
  /** Allowlist-shaped name when the query is exactly `?tool=<name>`. */
  name: string | null;
  /** Safe label for an error message. `invalid` when the raw value is not. */
  label: string;
};

/** Read `?tool=` from a request or payment URL. Absent when the key is missing. */
export function paidMcpToolQuery(url: string): PaidMcpToolQuery {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { present: false, name: null, label: "invalid" };
  }
  if (!parsed.searchParams.has(PAID_MCP_TOOL_QUERY_PARAM)) {
    return { present: false, name: null, label: "invalid" };
  }
  const raw = parsed.searchParams.get(PAID_MCP_TOOL_QUERY_PARAM) ?? "";
  const label =
    raw.length > 0 && raw.length <= 64 && /^[A-Za-z0-9_-]+$/.test(raw)
      ? raw
      : "invalid";
  return {
    present: true,
    name: paidMcpToolNameFromCatalogUrl(url),
    label,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Placeholder that satisfies a tool output schema.
 * Strings are the literal "example", numbers are 0 (or the schema minimum).
 * Not a live market snapshot.
 */
function exampleFromOutputSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return {};
  }
  const record = schema as Record<string, unknown>;
  if ("const" in record) {
    return record.const;
  }
  if (Array.isArray(record.enum) && record.enum.length > 0) {
    return record.enum[0];
  }
  const branches = record.anyOf ?? record.oneOf;
  if (Array.isArray(branches) && branches.length > 0) {
    const preferred =
      branches.find((branch) => {
        if (!branch || typeof branch !== "object" || Array.isArray(branch)) {
          return false;
        }
        return (branch as { type?: unknown }).type !== "null";
      }) ?? branches[0];
    return exampleFromOutputSchema(preferred);
  }
  const rawType = record.type;
  const typeName = Array.isArray(rawType)
    ? (rawType.find((item) => item !== "null") ?? rawType[0])
    : rawType;
  if (typeName === "string") {
    return "example";
  }
  if (typeName === "number" || typeName === "integer") {
    return typeof record.minimum === "number" ? record.minimum : 0;
  }
  if (typeName === "boolean") {
    return false;
  }
  if (typeName === "null") {
    return null;
  }
  if (typeName === "array") {
    return [];
  }
  const properties = record.properties;
  const required = Array.isArray(record.required)
    ? record.required.filter((item): item is string => typeof item === "string")
    : [];
  const example: Record<string, unknown> = {};
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    return example;
  }
  const props = properties as Record<string, unknown>;
  for (const key of required) {
    example[key] = exampleFromOutputSchema(props[key]);
  }
  return example;
}

/**
 * Lean bazaar `output` — `{ example }` only (no full MCP outputSchema spread).
 * Prefer a realistic illustrative example when one is already maintained;
 * otherwise a minimal schema-shaped object (required fields only).
 */
function bazaarOutputForTool(tool: {
  name: string;
  outputSchema?: Record<string, unknown>;
}): { example: Record<string, unknown> } {
  if (tool.name === "get_network_overview") {
    return { example: { ...PAID_PRODUCT_OUTPUT_EXAMPLE } };
  }
  const schema = tool.outputSchema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { example: {} };
  }
  const built = exampleFromOutputSchema(schema);
  const example =
    built !== null && typeof built === "object" && !Array.isArray(built)
      ? (built as Record<string, unknown>)
      : {};
  return { example };
}

/**
 * Bazaar catalog prose for CDP content policy: what the tool returns,
 * non-imperative, no "Use when…" openings, no cross-tool routing.
 * tools/list keeps the synced artifact descriptions unchanged.
 */
export const PAID_MCP_BAZAAR_CATALOG_DESCRIPTIONS: Readonly<
  Record<string, string>
> = {
  calculate_mining_economics:
    "Returns a bounded daily revenue, electricity-cost, and gross-profit estimate for one ASIC model at a caller-supplied power price, with assumptions and a disclaimer (not a guarantee).",
  get_asic_break_even_cost:
    "Returns ASIC break-even power cost over a lookback span.",
  get_asic_energy_calc:
    "Returns per-model ASIC energy economics (power and efficiency).",
  get_asic_hashrate_costs:
    "Returns hashrate cost broken down by energy sector.",
  get_asic_manufacturers: "Returns the list of ASIC manufacturers.",
  get_asic_models:
    "Returns the ASIC miner catalog, including specs; optional include_inactive includes retired models.",
  get_asic_price_index:
    "Returns ASIC prices grouped by efficiency bucket for a currency and lookback span.",
  get_asic_price_per_model:
    'Returns ASIC price quotes per model, optionally filtered by manufacturer slug or "all".',
  get_asic_roi:
    "Returns published ASIC return-on-investment estimates in one currency.",
  get_bitcoin_price:
    "Returns Bitcoin OHLCV history from the mining dataset for a lookback span.",
  get_braiins_spot_bars:
    "Returns public Braiins Hashpower spot OHLC bars for a required interval.",
  get_braiins_spot_orderbook:
    "Returns the public Braiins Hashpower spot order book aggregated by price level (bids highest-first, asks lowest-first), with prices in satoshis per EH/day.",
  get_braiins_spot_settings:
    "Returns public Braiins Hashpower spot market bid limits: tick size, price, amount, speed-limit bounds, and related duration limits.",
  get_braiins_spot_stats:
    "Returns the current public Braiins Hashpower spot snapshot: trading status, best bid/ask, last price, 24h volume, and matched or available hashrate.",
  get_braiins_spot_trades:
    "Returns the most recent public Braiins Hashpower spot trades, newest first.",
  get_coingecko_btc_coin:
    "Returns the Bitcoin coin-detail payload from CoinGecko /coins/bitcoin, including market data when requested.",
  get_coingecko_btc_history:
    "Returns CoinGecko's Bitcoin market snapshot for one calendar date in dd-mm-yyyy form.",
  get_coingecko_btc_market_chart:
    "Returns a Bitcoin price, market-cap, and volume series from CoinGecko for a relative lookback window.",
  get_coingecko_btc_market_chart_range:
    "Returns a Bitcoin price, market-cap, and volume series from CoinGecko for an explicit Unix time range.",
  get_coingecko_btc_markets:
    "Returns Bitcoin's CoinGecko markets row: market cap, volume, and price-change percentages.",
  get_coingecko_btc_ohlc:
    "Returns Bitcoin OHLC candles from CoinGecko, normalized to timestamp_ms, open, high, low, and close.",
  get_coingecko_btc_price:
    "Returns the current Bitcoin spot price from CoinGecko, with optional market-cap, 24h volume, and 24h change.",
  get_coingecko_btc_tickers:
    "Returns Bitcoin exchange tickers for market context.",
  get_coingecko_global:
    "Returns CoinGecko global market totals, including Bitcoin market-cap dominance.",
  get_coingecko_ping: "Returns CoinGecko Demo API /ping connectivity status.",
  get_current_hashprice:
    "Returns the latest Bitcoin mining hashprice for one currency and hash unit.",
  get_derivatives_orderbook:
    "Returns the live Luxor hashrate-forward order book with current and prior-day spot hashprice and quoted contracts with mid-market prices and price ladders.",
  get_electricity_overview:
    "Returns a short electricity-market overview for a span such as 7D, 1M, 1Y, or 5Y.",
  get_electricity_price_per_sector:
    "Returns electricity prices split by sector over a long lookback span (5Y or ALL).",
  get_energy_consumption_index:
    "Returns the Bitcoin network energy-consumption estimate.",
  get_hashprice:
    "Returns historical Bitcoin mining hashprice (revenue per unit of hashrate per day) for the requested currency, hash unit, span, and aggregation bucket.",
  get_hashprice_volatility: "Returns the 30-day rolling hashprice volatility.",
  get_network_blocktime:
    "Returns the Bitcoin network's average block time over a lookback span.",
  get_network_difficulty:
    "Returns the historical Bitcoin network difficulty series for a lookback span.",
  get_network_difficulty_adjustment:
    "Returns the historical series of Bitcoin difficulty adjustments over a lookback span.",
  get_network_hashrate:
    "Returns Bitcoin network hashrate as an SMA series for the requested window; span defaults to 1M.",
  get_network_overview:
    "Returns the current rights-cleared Bitcoin network snapshot (height and difficulty) with units, source timestamps, and freshness limits.",
  get_pool_hashrate:
    "Returns Luxor Pool's own hashrate and worker telemetry over 5-minute, 1-hour, and 24-hour windows, plus the pool-reported hashprice.",
};

/** Catalog description for one allowlisted tool; falls back only for unknown names. */
export function paidMcpBazaarCatalogDescription(tool: {
  name: string;
  description: string;
}): string {
  const mapped = PAID_MCP_BAZAAR_CATALOG_DESCRIPTIONS[tool.name];
  if (mapped) {
    return mapped;
  }
  return tool.description.trim();
}

/**
 * `resource.description` on a per-tool MCP 402. Buyers echo this into
 * `paymentPayload.resource`; CDP content-policy screens it with bazaar
 * metadata. Use the same non-imperative catalog prose as
 * `info.input.description` — not the session metering paragraph in
 * {@link paidMcpBtcInsightsDescription}.
 */
export function paidMcpChallengeResourceDescription(
  toolName?: string | null,
): string {
  return paidMcpBazaarCatalogDescription(resolveBazaarTool(toolName));
}

function resolveBazaarTool(toolName?: string | null) {
  if (toolName) {
    const named = btcInsightsToolByName(toolName);
    if (named) {
      return named;
    }
  }
  const fallback = btcInsightsToolByName(PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL);
  if (!fallback) {
    throw new Error(
      "btc-insights example tool is missing from the synced snapshot",
    );
  }
  return fallback;
}

/**
 * Resource URL advertised on the 402 for this tools/call.
 * Empty bodies fall back to the example tool. The session URL is the
 * request origin and route, not a hardcoded public hostname.
 */
export function paidMcpToolResourceUrlForChallenge(
  sessionResourceUrl: string,
  toolName?: string | null,
): string {
  return paidMcpToolResourceUrl(
    sessionResourceUrl,
    resolveBazaarTool(toolName).name,
  );
}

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
 * (TA-212 / TA-217). Settle registration opens only with dual TA-221 flags.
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

export function paidProductBazaarExtensions() {
  return declareHttpGetDiscovery({
    method: "GET",
    output: {
      example: { ...PAID_PRODUCT_OUTPUT_EXAMPLE },
    },
  });
}

/**
 * Per-tool Bazaar `extensions.bazaar` for unpaid 402 on paid MCP btc-insights.
 *
 * `@x402/extensions` MCP form: `declareDiscoveryExtension({ toolName,
 * inputSchema, example, output })`. toolName, inputSchema, and the input
 * example come from the synced artifact. Bazaar `description` is catalog
 * prose ({@link paidMcpBazaarCatalogDescription}) — not the instructional
 * tools/list text — for CDP content policy. `transport` is streamable HTTP.
 * `info.output` is lean `{ type: "json", example }` without spreading the
 * full MCP `outputSchema`. Prefer a realistic illustrative example when
 * maintained; otherwise a schema-shaped minimal object (required fields).
 * The helper's schema keeps `additionalProperties: false` on `info.input`
 * and does not set it on `info.output`.
 * The distinct catalog URL is `paidMcpToolResourceUrl` (https URL plus
 * `?tool=<name>`), not a field inside this extension. No public PNG/JPG
 * icon is checked in, so `resource.iconUrl` is omitted.
 */
export function paidMcpBtcInsightsBazaarExtensions(toolName?: string | null) {
  const tool = resolveBazaarTool(toolName);
  return declareDiscoveryExtension({
    toolName: tool.name,
    description: paidMcpBazaarCatalogDescription(tool),
    transport: "streamable-http",
    inputSchema: cloneJson(tool.inputSchema),
    example: cloneJson(tool.example),
    output: bazaarOutputForTool(tool),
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
    },
  };
}

/**
 * Product route config for Option B network-overview. Live Worker registers
 * this only when `productEnabled` and `productDeliveryReady` are both true.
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
