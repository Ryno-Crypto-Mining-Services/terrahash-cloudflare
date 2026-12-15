/**
 * Decision 6: Hashrate Index tools are never sellable on x402.
 * Paid btc-insights allowlist and pricing catalog must match this set.
 * Twin of the registry paid Mongo allowlist (terrahash-ansible).
 */

/** Exact paid-route / pricing-catalog allowlist (order matches paid-routes.json). */
export const DECISION_6_PAID_ALLOWED_TOOLS = [
  "get_braiins_spot_orderbook",
  "get_braiins_spot_trades",
  "get_braiins_spot_bars",
  "get_braiins_spot_stats",
  "get_braiins_spot_settings",
  "get_derivatives_orderbook",
  "get_pool_hashrate",
  "get_network_overview",
] as const;

export type Decision6PaidAllowedTool =
  (typeof DECISION_6_PAID_ALLOWED_TOOLS)[number];

/**
 * Hashrate Index and HI-derived catalog names that must never appear on a
 * paid x402 route or in the sellable pricing snapshot.
 */
export const HI_NEVER_SELLABLE_TOOLS = [
  "get_hashprice",
  "get_current_hashprice",
  "get_hashprice_volatility",
  "get_network_hashrate",
  "calculate_mining_economics",
  "get_asic_break_even_cost",
  "get_asic_energy_calc",
  "get_asic_hashrate_costs",
  "get_asic_manufacturers",
  "get_asic_models",
  "get_asic_price_index",
  "get_asic_price_per_model",
  "get_asic_roi",
  "get_bitcoin_price",
  "get_electricity_overview",
  "get_electricity_price_per_sector",
  "get_energy_consumption_index",
  "get_network_blocktime",
  "get_network_difficulty",
  "get_network_difficulty_adjustment",
] as const;

export type HiNeverSellableTool = (typeof HI_NEVER_SELLABLE_TOOLS)[number];

const decision6Set = new Set<string>(DECISION_6_PAID_ALLOWED_TOOLS);
const hiNeverSet = new Set<string>(HI_NEVER_SELLABLE_TOOLS);

export function isDecision6PaidAllowedTool(name: string): boolean {
  return decision6Set.has(name);
}

export function isHiNeverSellableTool(name: string): boolean {
  return hiNeverSet.has(name);
}

/**
 * Fail-closed Decision 6 check for mcp/btc-insights allowedTools.
 * Returns an error message, or null when the list is exact.
 */
export function decision6PaidAllowlistError(
  allowedTools: readonly string[] | undefined,
): string | null {
  if (!allowedTools || allowedTools.length === 0) {
    return "btc-insights allowedTools must be the Decision 6 paid allowlist";
  }
  for (const name of allowedTools) {
    if (isHiNeverSellableTool(name)) {
      return `btc-insights allowedTools includes Hashrate Index tool ${name}`;
    }
  }
  if (
    allowedTools.length !== DECISION_6_PAID_ALLOWED_TOOLS.length ||
    allowedTools.some(
      (name, index) => name !== DECISION_6_PAID_ALLOWED_TOOLS[index],
    )
  ) {
    return `btc-insights allowedTools must equal Decision 6 paid allowlist (${DECISION_6_PAID_ALLOWED_TOOLS.join(", ")})`;
  }
  return null;
}

/**
 * Strip HI tool-name cross-references from sellable / discovery descriptions
 * so public catalogs do not recommend tools Decision 6 forbids.
 * Twin of scripts/lib/decision6-paid-tools.mjs sanitizeDecision6Description.
 */
export function sanitizeDecision6Description(description: string): string {
  let text = String(description ?? "");
  for (const name of HI_NEVER_SELLABLE_TOOLS) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(
      new RegExp(`[^.\\n]*\\b${escaped}\\b[^.\\n]*\\.?`, "g"),
      "",
    );
  }
  text = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return text.length === 0 ? "" : `${text}\n`;
}

/** True when text still contains a Hashrate Index tool name as a whole word. */
export function descriptionMentionsHiTool(text: string): boolean {
  const haystack = String(text ?? "");
  return HI_NEVER_SELLABLE_TOOLS.some((name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(
      haystack,
    ),
  );
}
