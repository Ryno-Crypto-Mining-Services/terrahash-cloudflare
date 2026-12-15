/**
 * Regenerate the x402 btc-insights tools snapshot from the vendored
 * tools/list artifact. The artifact is schemas/generated/tools-list.json
 * from btc-insights-mcp-server main.
 *
 *   node scripts/sync-btc-insights-tools.mjs
 *   node scripts/sync-btc-insights-tools.mjs --check
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorPath = join(
  root,
  "apps/x402-gateway/vendor/btc-insights-mcp-server/tools-list.json",
);
const routesPath = join(root, "apps/x402-gateway/config/paid-routes.json");
const outPath = join(root, "apps/x402-gateway/config/btc-insights-tools.json");

const EXCLUDED = new Set(["get_asset_status", "set_asset_maintenance"]);

/** Decision 6: Hashrate Index tools must never be sellable on x402. */
const HI_NEVER_SELLABLE = new Set([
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
]);

/** Exact Decision 6 paid allowlist (order matches paid-routes.json). */
const DECISION_6_PAID_ALLOWED = [
  "get_braiins_spot_orderbook",
  "get_braiins_spot_trades",
  "get_braiins_spot_bars",
  "get_braiins_spot_stats",
  "get_braiins_spot_settings",
  "get_derivatives_orderbook",
  "get_pool_hashrate",
  "get_network_overview",
];

function canonical(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

export function buildSnapshot(artifact, routes) {
  const row = routes.find(
    (entry) => entry.kind === "mcp" && entry.slug === "btc-insights",
  );
  if (
    !row ||
    !Array.isArray(row.allowedTools) ||
    row.allowedTools.length === 0
  ) {
    throw new Error("paid-routes.json is missing btc-insights allowedTools");
  }
  const byName = new Map();
  for (const tool of artifact.tools ?? []) {
    if (!tool || typeof tool.name !== "string") {
      throw new Error("vendored tools-list entry is missing name");
    }
    if (EXCLUDED.has(tool.name)) {
      throw new Error(
        `vendored tools-list includes excluded tool ${tool.name}`,
      );
    }
    const catalogReadOnly =
      tool.readOnly === true ||
      (tool.readOnly === undefined && artifact.filter === "read-only");
    if (!catalogReadOnly) {
      throw new Error(
        `vendored tools-list tool ${tool.name} must set readOnly true`,
      );
    }
    byName.set(tool.name, tool);
  }
  for (const name of row.allowedTools) {
    if (EXCLUDED.has(name)) {
      throw new Error(`allowedTools includes excluded tool ${name}`);
    }
    if (HI_NEVER_SELLABLE.has(name)) {
      throw new Error(
        `allowedTools includes Hashrate Index tool ${name} (Decision 6: never sellable on x402)`,
      );
    }
  }
  if (
    row.allowedTools.length !== DECISION_6_PAID_ALLOWED.length ||
    row.allowedTools.some((name, i) => name !== DECISION_6_PAID_ALLOWED[i])
  ) {
    throw new Error(
      `btc-insights allowedTools must equal Decision 6 paid allowlist (${DECISION_6_PAID_ALLOWED.join(", ")})`,
    );
  }
  const snapshot = [];
  for (const name of row.allowedTools) {
    const tool = byName.get(name);
    if (!tool) {
      throw new Error(
        `allowed tool ${name} is missing from the vendored tools-list artifact`,
      );
    }
    if (!tool.inputSchema || typeof tool.inputSchema !== "object") {
      throw new Error(`${name} is missing inputSchema`);
    }
    const example = toolExample(tool);
    if (!example) {
      throw new Error(`${name} is missing an object example`);
    }
    if (typeof tool.description !== "string" || tool.description.length === 0) {
      throw new Error(`${name} is missing a description`);
    }
    const entry = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      example,
    };
    if (tool.outputSchema && typeof tool.outputSchema === "object") {
      entry.outputSchema = tool.outputSchema;
    }
    snapshot.push(entry);
  }
  return snapshot;
}

function toolExample(tool) {
  for (const candidate of [tool.example, tool.exampleArguments]) {
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (invokedDirectly()) {
  await main();
}

async function main() {
  const check = process.argv.includes("--check");
  const [artifact, routes, current] = await Promise.all([
    readFile(vendorPath, "utf8").then((text) => JSON.parse(text)),
    readFile(routesPath, "utf8").then((text) => JSON.parse(text)),
    readFile(outPath, "utf8")
      .then((text) => JSON.parse(text))
      .catch((err) => {
        if (check || err.code !== "ENOENT") {
          throw err;
        }
        return null;
      }),
  ]);

  const snapshot = buildSnapshot(artifact, routes);
  if (check) {
    if (canonical(current) !== canonical(snapshot)) {
      throw new Error(
        "config/btc-insights-tools.json drifted from vendor/btc-insights-mcp-server/tools-list.json. Run node scripts/sync-btc-insights-tools.mjs",
      );
    }
    console.log(
      `btc-insights tools snapshot matches the vendored artifact (${snapshot.length} tools).`,
    );
  } else {
    await writeFile(outPath, `${JSON.stringify(snapshot, null, 2)}\n`);
    console.log(`wrote ${snapshot.length} tools to ${outPath}`);
  }
}
