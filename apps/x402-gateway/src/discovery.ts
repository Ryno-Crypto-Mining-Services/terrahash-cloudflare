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
 * `@x402/extensions@2.33.0` `DeclareDiscoveryExtensionInput` omits `method`
 * via DistributiveOmit even though runtime + CDP docs require it for HTTP
 * routes. Keep an explicit local input and cast at the SDK boundary.
 */
type HttpGetDiscoveryDeclaration = {
  method: "GET";
  output: { example: Record<string, unknown> };
};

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
 * Paid MCP session sale (`POST /v1/paid/mcp/btc-insights`). Declared as an
 * HTTP POST JSON Bazaar resource (Agentic Market seller quickstart shape) so
 * unpaid 402 `PAYMENT-REQUIRED` carries `extensions.bazaar` with
 * `info.input` = tools/call request and `info.output.example` = JSON-RPC
 * result. Official Bazaar/SDK: request → input, response → output (wizard
 * samples that swap those fields are incorrect).
 */
export const PAID_MCP_BTC_INSIGHTS_DESCRIPTION =
  "TerraHash BTC Insights paid MCP session over x402 exact USDC. $0.01 USDC buys a 1-hour session of 10 tool calls ($0.001 per call). Read-only Bitcoin network and market tools via streamable-http tools/call.";

/** Challenge description for a paid session row. */
export function paidSessionChallengeDescription(row: {
  kind: string;
  slug: string;
  sessionCallCap: number;
}): string {
  if (row.kind === "mcp" && row.slug === "btc-insights") {
    return PAID_MCP_BTC_INSIGHTS_DESCRIPTION;
  }
  return `Session access to ${row.kind}/${row.slug} (${row.sessionCallCap} tool calls)`;
}

/** Representative allowlisted tool for Bazaar catalog + Agentic Market validate. */
export const PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL =
  "get_network_hashrate" as const;

/** tools/call `params.arguments` example for get_network_hashrate. */
export const PAID_MCP_BTC_INSIGHTS_TOOL_INPUT_EXAMPLE = {
  sma: "30D",
  span: "1M",
} as const;

/**
 * Full JSON-RPC `tools/call` POST body advertised in `info.input.body`.
 * This is the request agents should construct — not the response.
 */
export const PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_EXAMPLE = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
    arguments: { ...PAID_MCP_BTC_INSIGHTS_TOOL_INPUT_EXAMPLE },
  },
} as const;

/**
 * JSON Schema for the tools/call request body (`schema.properties.input.body`
 * via `declareDiscoveryExtension` inputSchema).
 */
export const PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_SCHEMA = {
  type: "object",
  properties: {
    jsonrpc: { type: "string", const: "2.0" },
    id: {},
    method: { type: "string", const: "tools/call" },
    params: {
      type: "object",
      properties: {
        name: {
          type: "string",
          const: PAID_MCP_BTC_INSIGHTS_EXAMPLE_TOOL,
        },
        arguments: {
          type: "object",
          properties: {
            sma: {
              type: "string",
              description: "SMA window for network hashrate (for example 30D).",
            },
            span: {
              type: "string",
              description: "Lookback span for the series (for example 1M).",
            },
          },
          required: ["sma", "span"],
          additionalProperties: false,
        },
      },
      required: ["name", "arguments"],
      additionalProperties: false,
    },
  },
  required: ["jsonrpc", "method", "params"],
  additionalProperties: false,
} as const;

/**
 * Illustrative JSON-RPC success envelope for `info.output.example`.
 * Descriptive snapshot only — not live market truth.
 */
export const PAID_MCP_BTC_INSIGHTS_OUTPUT_EXAMPLE = {
  jsonrpc: "2.0",
  id: 1,
  result: {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          resource: "btc.network_hashrate",
          status: "ok",
          data: {
            sma: "30D",
            span: "1M",
            hashrate_eh: 650.2,
            unit: "EH/s",
          },
          provenance: {
            source: "btc-insights-mcp",
            capability: "get_network_hashrate",
          },
        }),
      },
    ],
  },
} as const;

/**
 * JSON Schema for the illustrative JSON-RPC result (`output.schema` → embeds
 * under bazaar `schema.properties.output.properties.example`).
 */
export const PAID_MCP_BTC_INSIGHTS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    jsonrpc: { type: "string", const: "2.0" },
    id: {},
    result: {
      type: "object",
      properties: {
        content: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string" },
              text: { type: "string" },
            },
            required: ["type", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["content"],
      additionalProperties: false,
    },
  },
  required: ["jsonrpc", "result"],
  additionalProperties: false,
} as const;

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
 * Bazaar `extensions.bazaar` for unpaid 402 on paid MCP btc-insights.
 *
 * Worker adaptation of Agentic Market Express wizard wiring (no Express):
 * `declareDiscoveryExtension` + session-gate `bazaarResourceServerExtension`.
 * Orientation (official Bazaar/SDK — wizard scaffolds swap these incorrectly):
 * - `info.input` = tools/call request (POST JSON body)
 * - `inputSchema` = tools/call request schema
 * - `info.output.example` = illustrative JSON-RPC result
 * - `output.schema` = result schema (SDK embeds under bazaar.schema)
 */
export function paidMcpBtcInsightsBazaarExtensions() {
  return declareHttpPostJsonDiscovery({
    method: "POST",
    bodyType: "json",
    input: { ...PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_EXAMPLE },
    inputSchema: {
      ...(PAID_MCP_BTC_INSIGHTS_REQUEST_BODY_SCHEMA as Record<string, unknown>),
    },
    output: {
      example: { ...PAID_MCP_BTC_INSIGHTS_OUTPUT_EXAMPLE },
      schema: {
        ...(PAID_MCP_BTC_INSIGHTS_OUTPUT_SCHEMA as Record<string, unknown>),
      },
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
