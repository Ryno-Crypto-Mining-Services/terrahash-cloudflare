/**
 * Single source of truth for the live public x402 paid MCP offer.
 *
 * Both discovery.rynocrypto.com and rynocrypto.com must advertise these
 * facts. Tool names/schemas come from the gateway Decision 6 catalog;
 * price/payTo/network are pinned to the armed Base mainnet offer.
 *
 * Do not hand-edit generated discovery routes or site offer snippets —
 * rebuild from this module (and gateway config) instead.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DECISION_6_PAID_ALLOWED,
  decision6PaidAllowlistError,
  descriptionMentionsHiTool,
  sanitizeDecision6Description,
} from "./decision6-paid-tools.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Canonical paid MCP URL (gateway Worker; not discovery). */
export const LIVE_PAID_MCP_URL =
  "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights";

/** Base mainnet Exact USDC seller (full address; last4 CaC4). */
export const LIVE_PAY_TO = "0x52d046b281e630aA20f89E7e82d9B1F5cBc0CaC4";

/** Base mainnet CAIP-2. */
export const LIVE_NETWORK = "eip155:8453";

/** USDC on Base mainnet. */
export const LIVE_USDC_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * Must match apps/x402-gateway MAINNET_PAID_MCP_SESSION_PRICE and the
 * btc-insights row in paid-routes.json when that route is the public offer.
 */
export const LIVE_PRICE_USD = "$0.005";

/** USDC atomic units for LIVE_PRICE_USD (6 decimals). */
export const LIVE_AMOUNT_ATOMIC = "5000";

export const LIVE_FREE_METHODS = Object.freeze([
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/list",
  "server/discover",
]);

export const LIVE_PAID_METHODS = Object.freeze(["tools/call"]);

export const LIVE_SESSION_NOTE =
  "Verified 402 challenge: $0.005 Exact USDC per tools/call. Each call requires its own payment; no session token or call bundle.";

const BUG_REPORT_URL =
  "https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/issues";

export const LIVE_FOOTER_LINKS = Object.freeze([
  { href: "https://x.com/TerraHashIntel", label: "X feed (@TerraHashIntel)" },
  { href: "https://www.moltbook.com/u/ryno_cryptoclaw", label: "Moltbook" },
  { href: "https://rynocrypto.com/", label: "rynocrypto.com" },
  { href: BUG_REPORT_URL, label: "Report a bug on GitHub" },
]);

function loadJson(relPath) {
  return JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8"));
}

/** Convert Exact `$0.005`-style USD strings to USDC atomic amounts. */
export function usdPriceToAtomic(priceUsd) {
  const match = /^\$(\d+)(?:\.(\d{1,6}))?$/.exec(String(priceUsd).trim());
  if (!match) {
    throw new Error(`invalid Exact USD price: ${priceUsd}`);
  }
  const whole = match[1];
  const frac = (match[2] ?? "").padEnd(6, "0");
  const atomic = BigInt(whole) * 1_000_000n + BigInt(frac);
  return atomic.toString();
}

function loadBtcInsightsRoute() {
  const paidRoutes = loadJson("apps/x402-gateway/config/paid-routes.json");
  const route = paidRoutes.find(
    (entry) => entry.kind === "mcp" && entry.slug === "btc-insights",
  );
  if (!route) {
    throw new Error("paid-routes.json missing btc-insights mcp route");
  }
  return route;
}

function loadGatewayToolsByName() {
  const gatewayTools = loadJson(
    "apps/x402-gateway/config/btc-insights-tools.json",
  );
  if (!Array.isArray(gatewayTools)) {
    throw new Error("btc-insights-tools.json must be an array");
  }
  return new Map(gatewayTools.map((tool) => [tool.name, tool]));
}

/**
 * Full public catalog entries for the live paid MCP allowlist.
 * Descriptions are Decision-6 sanitized; schemas/examples come from the
 * gateway pricing snapshot.
 */
export function loadLivePaidTools() {
  const route = loadBtcInsightsRoute();
  const allowlistError = decision6PaidAllowlistError(route.allowedTools);
  if (allowlistError) {
    throw new Error(`live offer: ${allowlistError}`);
  }
  if (route.price !== LIVE_PRICE_USD) {
    throw new Error(
      `live offer: paid-routes btc-insights price ${route.price} !== ${LIVE_PRICE_USD}`,
    );
  }
  const atomicFromPrice = usdPriceToAtomic(route.price);
  if (atomicFromPrice !== LIVE_AMOUNT_ATOMIC) {
    throw new Error(
      `live offer: atomic ${atomicFromPrice} from ${route.price} !== ${LIVE_AMOUNT_ATOMIC}`,
    );
  }

  const byName = loadGatewayToolsByName();
  const tools = route.allowedTools.map((name) => {
    const tool = byName.get(name);
    if (!tool) {
      throw new Error(
        `gateway btc-insights-tools.json missing Decision 6 tool ${name}`,
      );
    }
    const description = sanitizeDecision6Description(tool.description).trim();
    if (!description || descriptionMentionsHiTool(description)) {
      throw new Error(
        `live offer description for ${name} must not reference HI tools`,
      );
    }
    const required = Array.isArray(tool.inputSchema?.required)
      ? tool.inputSchema.required
      : [];
    return {
      name: tool.name,
      description,
      required,
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
      outputSchema: tool.outputSchema,
      example:
        tool.example && typeof tool.example === "object" ? tool.example : {},
    };
  });

  if (tools.length !== DECISION_6_PAID_ALLOWED.length) {
    throw new Error(
      `expected ${DECISION_6_PAID_ALLOWED.length} Decision 6 tools, got ${tools.length}`,
    );
  }
  return tools;
}

/**
 * Canonical live offer object used by discovery + marketing site generators
 * and the cross-surface drift test.
 */
export function loadLiveX402Offer() {
  const tools = loadLivePaidTools();
  return {
    endpointUrl: LIVE_PAID_MCP_URL,
    payTo: LIVE_PAY_TO,
    network: LIVE_NETWORK,
    asset: "USDC",
    assetAddress: LIVE_USDC_ASSET,
    amountAtomic: LIVE_AMOUNT_ATOMIC,
    amountUsd: LIVE_PRICE_USD,
    scheme: "exact",
    freeMethods: [...LIVE_FREE_METHODS],
    paidMethods: [...LIVE_PAID_METHODS],
    sessionNote: LIVE_SESSION_NOTE,
    toolNames: tools.map((t) => t.name),
    tools,
    footerLinks: LIVE_FOOTER_LINKS,
    bugReportUrl: BUG_REPORT_URL,
    discoveryOrigin: "https://discovery.rynocrypto.com",
    autopilotNote:
      "More capabilities are planned through TerraHash Autopilot agents; they are not publicly callable from this paid MCP catalog.",
  };
}

/**
 * Pricing object shape expected in discovery services.json / catalog.
 */
export function livePricingRecord(offer = loadLiveX402Offer()) {
  return {
    scheme: offer.scheme,
    network: offer.network,
    asset: offer.asset,
    assetAddress: offer.assetAddress,
    amountAtomic: offer.amountAtomic,
    amountUsd: offer.amountUsd,
    payTo: offer.payTo,
    display: "per-call listing (current)",
    sessionNote: offer.sessionNote,
    mayChange: true,
  };
}

/**
 * Assert a services.json-style pricing block matches the live offer.
 * Returns an error string, or null when aligned.
 */
export function pricingDriftError(pricing, offer = loadLiveX402Offer()) {
  if (!pricing || typeof pricing !== "object") {
    return "pricing object missing";
  }
  const expected = livePricingRecord(offer);
  for (const key of [
    "scheme",
    "network",
    "asset",
    "assetAddress",
    "amountAtomic",
    "amountUsd",
    "payTo",
  ]) {
    if (pricing[key] !== expected[key]) {
      return `pricing.${key}=${pricing[key]} !== ${expected[key]}`;
    }
  }
  if (
    typeof pricing.sessionNote === "string" &&
    (/\$0\.01\b/.test(pricing.sessionNote) ||
      /\$0\.001\b/.test(pricing.sessionNote) ||
      /\b1-hour session\b/i.test(pricing.sessionNote) ||
      /\b10 tool calls\b/i.test(pricing.sessionNote))
  ) {
    return "pricing.sessionNote still describes stale session packaging";
  }
  return null;
}

/**
 * Assert tool name lists match the live Decision 6 catalog.
 */
export function toolNamesDriftError(names, offer = loadLiveX402Offer()) {
  if (!Array.isArray(names)) return "tool names must be an array";
  if (names.length !== offer.toolNames.length) {
    return `tool count ${names.length} !== ${offer.toolNames.length}`;
  }
  for (let i = 0; i < names.length; i++) {
    if (names[i] !== offer.toolNames[i]) {
      return `tool[${i}]=${names[i]} !== ${offer.toolNames[i]}`;
    }
  }
  return null;
}
