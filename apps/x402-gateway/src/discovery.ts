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
import paidRoutesJson from "../config/paid-routes.json";
import { btcInsightsToolByName } from "./btc-insights-tools";
import {
  decision6PaidAllowlistError,
  descriptionMentionsHiTool,
} from "./decision6-paid-tools";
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

/**
 * HTTP POST JSON declaration. `method` is required at runtime (CDP and
 * Agentic Market read `info.input.method`) even though
 * `DeclareDiscoveryExtensionInput` drops it with DistributiveOmit.
 */
type HttpPostJsonDiscoveryDeclaration = {
  method: "POST";
  bodyType: "json";
  input: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  output: {
    example: Record<string, unknown>;
    schema?: Record<string, unknown>;
  };
};

function declareHttpGetDiscovery(config: HttpGetDiscoveryDeclaration) {
  return declareDiscoveryExtension(
    config as unknown as Parameters<typeof declareDiscoveryExtension>[0],
  );
}

function declareHttpPostJsonDiscovery(
  config: HttpPostJsonDiscoveryDeclaration,
) {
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
 * Price sentence prefixed on 402 accepts and bazaar descriptions so buyers
 * and CDP content-policy see `$0.005` per call with no session bundle.
 */
export const PAID_MCP_PER_CALL_PRICE_SENTENCE =
  "$0.005 USDC per tool call. Each tools/call requires its own payment.";

/**
 * Paid MCP per-call sale (`POST /v1/paid/mcp/btc-insights`).
 * A request with no `?tool=` declares an HTTP POST JSON Bazaar entry on
 * the bare URL (the shape Agentic Market probes). A request with
 * `?tool=<toolName>` declares the MCP extension for that tool. The query
 * is on the request line, so the Worker and the CDP indexer both see it.
 * The live transport stays POST on that path; `initialize` and
 * `tools/list` still answer on the bare path.
 */
export function paidMcpBtcInsightsDescription(): string {
  return (
    `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ` +
    `${paidMcpMeteringSentence()} ` +
    "Free tools/list on this path publishes every allowlisted input schema."
  );
}

/** Default description captured for tests that do not override metering. */
export const PAID_MCP_BTC_INSIGHTS_DESCRIPTION =
  paidMcpBtcInsightsDescription();

/** 402 JSON / PAYMENT-REQUIRED description for a paid MCP row. */
export function paidRouteSessionDescription(row: {
  kind: string;
  slug: string;
}): string {
  if (row.kind === "mcp" && row.slug === "btc-insights") {
    return paidMcpBtcInsightsDescription();
  }
  return `Per-call access to ${row.kind}/${row.slug}. Each tools/call requires its own payment.`;
}

/**
 * Fallback catalog tool when the unpaid body does not name an allowlisted
 * tool (empty or unparseable probes). Schema and example come from the
 * synced artifact, not a hand-written copy. Must stay on the Decision 6
 * paid allowlist (never a Hashrate Index tool).
 */
export const PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL = "get_pool_hashrate" as const;

/**
 * Legacy seller identifier still accepted on in-flight payments.
 * New 402 challenges advertise {@link paidMcpToolResourceUrl} instead.
 */
export const PAID_MCP_TOOL_RESOURCE_PREFIX = "mcp://tool/";

const MCP_TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;

/** Query key that makes each tool a distinct resource the server can see. */
export const PAID_MCP_TOOL_QUERY_PARAM = "tool";

/**
 * Request opt-in so an unpaid tools/call challenge is HTTP 200.
 * Allowed beside `?tool=` on the request URL. It is not part of the
 * advertised payment resource URL.
 */
export const MCP_PAYMENT_RESULT_QUERY_PARAM = "challenge";
export const MCP_PAYMENT_RESULT_QUERY_VALUE = "mcp";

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
  /** Allowlist-shaped name for `?tool=<name>`, optionally with `challenge=mcp`. */
  name: string | null;
  /** Safe label for an error message. `invalid` when the raw value is not. */
  label: string;
};

/**
 * Read `?tool=` from the request URL. Absent when the key is missing.
 * `challenge=mcp` may sit beside `tool` so a client can opt into the
 * HTTP 200 payment result without changing the tool name. Any other
 * extra query still leaves the name unset.
 */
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
    name: paidMcpToolNameFromRequestUrl(parsed),
    label,
  };
}

/**
 * Tool name on a request URL. The catalog form is exactly `?tool=<name>`.
 * The HTTP 200 opt-in may add `challenge=mcp` before or after `tool`.
 */
function paidMcpToolNameFromRequestUrl(parsed: URL): string | null {
  const exact = paidMcpToolNameFromCatalogUrl(parsed.toString());
  if (exact) {
    return exact;
  }
  if (parsed.hash !== "" || parsed.username || parsed.password) {
    return null;
  }
  const name = parsed.searchParams.get(PAID_MCP_TOOL_QUERY_PARAM);
  if (!name || !MCP_TOOL_NAME_RE.test(name)) {
    return null;
  }
  const toolQuery = `${PAID_MCP_TOOL_QUERY_PARAM}=${name}`;
  const challengeQuery = `${MCP_PAYMENT_RESULT_QUERY_PARAM}=${MCP_PAYMENT_RESULT_QUERY_VALUE}`;
  if (
    parsed.search === `?${toolQuery}&${challengeQuery}` ||
    parsed.search === `?${challengeQuery}&${toolQuery}`
  ) {
    return name;
  }
  return null;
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
  get_derivatives_orderbook:
    "Returns the live Luxor hashrate-forward order book with current and prior-day spot hashprice and quoted contracts with mid-market prices and price ladders.",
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
 * metadata. Prefixes the per-call price sentence onto catalog prose.
 */
export function paidMcpChallengeResourceDescription(
  toolName?: string | null,
): string {
  return `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ${paidMcpBazaarCatalogDescription(resolveBazaarTool(toolName))}`;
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
 * Resource URL advertised on a per-tool (`?tool=`) 402.
 * A missing tool name falls back to the example tool. The session URL is
 * the request origin and route, not a hardcoded public hostname. Bare
 * requests (no `?tool=`) advertise the session URL itself.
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
 * Illustrative Luxor pool snapshot for the bare HTTP catalog example.
 * Numbers are a fixed sample so the Bazaar output is a real tools/call
 * result, not a live market quote and not the schema-minimum placeholders
 * used by the per-tool MCP `info.output`.
 */
const PAID_MCP_BARE_HTTP_TOOL_RESULT = {
  currency_type: "BTC",
  hashrate_5m: 8.4e16,
  hashrate_1h: 8.1e16,
  hashrate_24h: 7.9e16,
  active_workers_5m: 18420,
  hashprice: 0.00000052,
  minimum_payment_threshold: 0.001,
  provenance: {
    provider: "luxor",
    source_endpoint: "/api/v1/pool/hashrate",
    cache_hit: false,
    stale: false,
  },
} as const;

/**
 * JSON-RPC success envelope advertised as `info.output.example` on the
 * bare-URL HTTP entry. The probe POSTs {@link bareHttpToolsCallBody} and
 * this is the shape of a paid tools/call result.
 */
export const PAID_MCP_BARE_HTTP_OUTPUT_EXAMPLE = {
  jsonrpc: "2.0",
  id: 1,
  result: {
    isError: false,
    content: [
      {
        type: "text",
        text: JSON.stringify(PAID_MCP_BARE_HTTP_TOOL_RESULT),
      },
    ],
    structuredContent: { ...PAID_MCP_BARE_HTTP_TOOL_RESULT },
  },
} as const;

/**
 * JSON-RPC tools/call success the bazaar HTTP `output.example` can carry.
 * `result.content` is the tool response. `structuredContent` stays an open
 * object because each allowlisted tool returns a different shape. The
 * illustrative pool snapshot lives in the example, not as required fields.
 */
const PAID_MCP_BARE_HTTP_OUTPUT_SCHEMA = {
  description:
    "JSON-RPC tools/call result. result.content is an array of content blocks for the tool named in params.name.",
  type: "object",
  additionalProperties: false,
  required: ["jsonrpc", "result"],
  properties: {
    jsonrpc: { type: "string", const: "2.0" },
    id: {},
    result: {
      type: "object",
      additionalProperties: false,
      required: ["content", "isError"],
      properties: {
        isError: { type: "boolean" },
        content: {
          description: "Tool response content blocks.",
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["type", "text"],
            properties: {
              type: { type: "string", const: "text" },
              text: { type: "string" },
            },
          },
        },
        structuredContent: {
          description: "Tool-specific structured result for params.name.",
          type: "object",
        },
      },
    },
  },
} as const;

function isNonEmptyStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0)
  );
}

/**
 * Paid tool names for the bare-URL bazaar entry.
 * Same list the gateway enforces: `paid-routes.json` btc-insights
 * `allowedTools`, which must equal the Decision 6 paid allowlist.
 */
function btcInsightsPaidToolNames(): readonly string[] {
  const rows = paidRoutesJson as readonly {
    kind?: string;
    slug?: string;
    allowedTools?: unknown;
  }[];
  const route = rows.find(
    (entry) => entry.kind === "mcp" && entry.slug === "btc-insights",
  );
  const names = route?.allowedTools;
  if (!isNonEmptyStringList(names)) {
    throw new Error("paid-routes.json btc-insights allowedTools is missing");
  }
  const allowlistError = decision6PaidAllowlistError(names);
  if (allowlistError) {
    throw new Error(allowlistError);
  }
  return names;
}

function bareHttpExampleTool(toolNames: readonly string[]) {
  const name = toolNames.includes(PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL)
    ? PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL
    : toolNames[0];
  if (!name) {
    throw new Error("btc-insights paid allowlist is empty");
  }
  return resolveBazaarTool(name);
}

/** Schema prose for `params.arguments` on the bare HTTP tools/call body. */
export const PAID_MCP_BARE_HTTP_ARGUMENTS_DESCRIPTION =
  "Tool-specific arguments for the tool named in params.name.";

/**
 * Server-level description for the bare paid MCP URL.
 * Tool names come from {@link btcInsightsPaidToolNames}. Each sentence is
 * that tool's bazaar catalog prose, so the summary stays the real
 * description rather than a second hand-written list.
 */
export function paidMcpBareHttpServerDescription(
  toolNames: readonly string[] = btcInsightsPaidToolNames(),
): string {
  const parts = toolNames.map((name) => {
    const tool = btcInsightsToolByName(name);
    if (!tool) {
      throw new Error(
        `paid allowlist tool ${name} is missing from the btc-insights catalog`,
      );
    }
    const prose = paidMcpBazaarCatalogDescription(tool);
    if (
      prose.length === 0 ||
      prose.startsWith("Use when") ||
      descriptionMentionsHiTool(prose)
    ) {
      throw new Error(`catalog prose for ${name} is not bazaar-safe`);
    }
    return `${name}: ${prose}`;
  });
  const description =
    `${PAID_MCP_PER_CALL_PRICE_SENTENCE} ` +
    "BTC Insights paid MCP server. params.name is one allowlisted paid tool and params.arguments are tool-specific. " +
    parts.join(" ");
  if (
    description.startsWith("Use when") ||
    descriptionMentionsHiTool(description)
  ) {
    throw new Error("bare-URL bazaar description is not bazaar-safe");
  }
  return description;
}

function bareHttpToolsCallBody(tool: {
  name: string;
  example: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: tool.name,
      arguments: cloneJson(tool.example),
    },
  };
}

/**
 * JSON Schema for the tools/call POST body.
 * `params.name` is the paid allowlist. `params.arguments` is tool-specific
 * rather than one tool's input schema. `example` is set on `params` because
 * catalog UIs copy that keyword for object fields and otherwise store null.
 */
function bareHttpToolsCallSchema(
  toolNames: readonly string[],
  exampleParams: { name: string; arguments: Record<string, unknown> },
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["jsonrpc", "method", "params"],
    properties: {
      jsonrpc: { type: "string", const: "2.0" },
      id: {},
      method: { type: "string", const: "tools/call" },
      params: {
        type: "object",
        additionalProperties: false,
        required: ["name", "arguments"],
        description:
          "params.name is one allowlisted paid tool. params.arguments are tool-specific.",
        example: {
          name: exampleParams.name,
          arguments: cloneJson(exampleParams.arguments),
        },
        properties: {
          name: {
            type: "string",
            enum: [...toolNames],
            description: "Paid tool to call.",
          },
          arguments: {
            type: "object",
            description: PAID_MCP_BARE_HTTP_ARGUMENTS_DESCRIPTION,
            example: cloneJson(exampleParams.arguments),
          },
        },
      },
    },
  };
}

/**
 * Bare-URL Bazaar `extensions.bazaar` for unpaid 402 on paid MCP btc-insights
 * when the request has no `?tool=`.
 *
 * HTTP POST JSON form from `declareDiscoveryExtension`: `info.input.type`
 * is `http`, `method` is POST, `bodyType` is json, and `body` is a full
 * JSON-RPC `tools/call`. `params.name` is an enum of every paid allowlisted
 * tool. The example body uses one allowlisted tool so `params` is not null.
 * `info.output.example` is a JSON-RPC result whose `result.content` is an
 * array of content blocks. `extensions.bazaar.schema` is the schema
 * `declareDiscoveryExtension` builds for that HTTP shape.
 * `resource.url` stays the bare session URL; this object does not append
 * `?tool=`. Resource description is {@link paidMcpBareHttpServerDescription}.
 */
export function paidMcpBtcInsightsBareHttpBazaarExtensions() {
  const toolNames = btcInsightsPaidToolNames();
  const tool = bareHttpExampleTool(toolNames);
  const exampleParams = {
    name: tool.name,
    arguments: cloneJson(tool.example),
  };
  return declareHttpPostJsonDiscovery({
    method: "POST",
    bodyType: "json",
    input: bareHttpToolsCallBody(tool),
    inputSchema: bareHttpToolsCallSchema(toolNames, exampleParams),
    output: {
      example: {
        ...PAID_MCP_BARE_HTTP_OUTPUT_EXAMPLE,
        result: {
          ...PAID_MCP_BARE_HTTP_OUTPUT_EXAMPLE.result,
          structuredContent: { ...PAID_MCP_BARE_HTTP_TOOL_RESULT },
        },
      },
      schema: {
        ...(PAID_MCP_BARE_HTTP_OUTPUT_SCHEMA as Record<string, unknown>),
      },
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
    description: paidMcpChallengeResourceDescription(tool.name),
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
