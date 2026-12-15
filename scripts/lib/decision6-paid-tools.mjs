/**
 * Decision 6: Hashrate Index tools are never sellable on x402.
 * Shared by sync, discovery build, and node tests (Worker runtime uses the TS twin).
 */

/** Exact paid-route / pricing-catalog allowlist (order matches paid-routes.json). */
export const DECISION_6_PAID_ALLOWED = [
  "get_braiins_spot_orderbook",
  "get_braiins_spot_trades",
  "get_braiins_spot_bars",
  "get_braiins_spot_stats",
  "get_braiins_spot_settings",
  "get_derivatives_orderbook",
  "get_pool_hashrate",
  "get_network_overview",
];

/**
 * Hashrate Index and HI-derived catalog names that must never appear on a
 * paid x402 route, sellable pricing snapshot, or discovery advertisement.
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
];

export const HI_NEVER_SELLABLE = new Set(HI_NEVER_SELLABLE_TOOLS);

/**
 * Fail-closed Decision 6 check for mcp/btc-insights allowedTools.
 * Returns an error message, or null when the list is exact.
 */
export function decision6PaidAllowlistError(allowedTools) {
  if (!allowedTools || allowedTools.length === 0) {
    return "btc-insights allowedTools must be the Decision 6 paid allowlist";
  }
  for (const name of allowedTools) {
    if (HI_NEVER_SELLABLE.has(name)) {
      return `btc-insights allowedTools includes Hashrate Index tool ${name}`;
    }
  }
  if (
    allowedTools.length !== DECISION_6_PAID_ALLOWED.length ||
    allowedTools.some((name, index) => name !== DECISION_6_PAID_ALLOWED[index])
  ) {
    return `btc-insights allowedTools must equal Decision 6 paid allowlist (${DECISION_6_PAID_ALLOWED.join(", ")})`;
  }
  return null;
}
