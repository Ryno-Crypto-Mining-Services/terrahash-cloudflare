/**
 * Bazaar discovery metadata — single source of truth for route descriptions
 * and `extensions.bazaar` declarations used by CDP Path B.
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
 * Catalog key is (`<session-url>#<toolName>`, toolName). The fragment is
 * the tool name from that artifact. HTTP does not transmit fragments, so
 * unpaid probes are routed by JSON-RPC `params.name`. The live transport
 * stays POST on the session path.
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

/**
 * Public HTTPS catalog URL for one tool. `sessionResourceUrl` is the
 * request-derived session transport (origin + route, no query or fragment).
 * The fragment is the tool name from the synced artifact.
 */
export function paidMcpToolResourceUrl(
  sessionResourceUrl: string,
  toolName: string,
): string {
  const parsed = new URL(sessionResourceUrl);
  parsed.search = "";
  parsed.hash = toolName;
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
 * Tool name from a catalog resource URL.
 * Accepts the legacy `mcp://tool/<name>` form and the https URL whose
 * fragment is the tool name. The fragment is not on the HTTP request line;
 * callers use this for payment payloads that copied `resource.url`.
 */
export function paidMcpToolNameFromCatalogUrl(url: string): string | null {
  const fromScheme = paidMcpToolNameFromResourceUrl(url);
  if (fromScheme) {
    return fromScheme;
  }
  try {
    const hash = new URL(url).hash;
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

function bazaarOutputForTool(tool: {
  outputSchema?: Record<string, unknown>;
}): { example: Record<string, unknown>; schema?: Record<string, unknown> } {
  const schema = tool.outputSchema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { example: {} };
  }
  const built = exampleFromOutputSchema(schema);
  const example =
    built !== null && typeof built === "object" && !Array.isArray(built)
      ? (built as Record<string, unknown>)
      : {};
  return { example, schema: cloneJson(schema) };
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

/**
 * Per-tool Bazaar `extensions.bazaar` for unpaid 402 on paid MCP btc-insights.
 *
 * `@x402/extensions` MCP form: `declareDiscoveryExtension({ toolName,
 * inputSchema, example, output })`. toolName, description, inputSchema, and
 * the input example all come from the synced artifact. `transport` is
 * streamable HTTP. `info.output` is `{ type: "json", example }` from the
 * same helper. The output example is a schema-shaped placeholder (required
 * fields only), not a live reading. The helper's schema keeps
 * `additionalProperties: false` on `info.input` and does not set it on
 * `info.output`.
 * The distinct catalog URL is `paidMcpToolResourceUrl` (https URL plus
 * `#toolName`), not a field inside this extension. No public PNG/JPG icon
 * is checked in, so `resource.iconUrl` is omitted.
 */
export function paidMcpBtcInsightsBazaarExtensions(toolName?: string | null) {
  const tool = resolveBazaarTool(toolName);
  return declareDiscoveryExtension({
    toolName: tool.name,
    description: tool.description,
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
      extensions: paidPingBazaarExtensions(),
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
