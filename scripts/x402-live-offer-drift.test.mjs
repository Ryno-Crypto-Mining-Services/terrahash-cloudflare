/**
 * Cross-surface drift guard: discovery + marketing site must match the
 * gateway live x402 offer (price, payTo, tool count/names).
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  LIVE_AMOUNT_ATOMIC,
  LIVE_PAID_MCP_URL,
  LIVE_PAY_TO,
  LIVE_PRICE_USD,
  loadLiveX402Offer,
  pricingDriftError,
  toolNamesDriftError,
  usdPriceToAtomic,
} from "./lib/x402-live-offer.mjs";
import { DECISION_6_PAID_ALLOWED } from "./lib/decision6-paid-tools.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), "utf8");
}

function readJson(rel) {
  return JSON.parse(read(rel));
}

function writeSiteOfferSnippet(offer) {
  const dir = resolve(repoRoot, "apps/rynocrypto-site/content/generated");
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, "live-x402-offer.json");
  writeFileSync(
    path,
    JSON.stringify(
      {
        endpointUrl: offer.endpointUrl,
        amountAtomic: offer.amountAtomic,
        amountUsd: offer.amountUsd,
        network: offer.network,
        payTo: offer.payTo,
        assetAddress: offer.assetAddress,
        toolNames: offer.toolNames,
        toolCount: offer.tools.length,
        session: false,
        source: "scripts/lib/x402-live-offer.mjs",
      },
      null,
      2,
    ) + "\n",
  );
  return path;
}

test("usdPriceToAtomic maps $0.005 to 5000", () => {
  assert.equal(usdPriceToAtomic("$0.005"), "5000");
  assert.equal(usdPriceToAtomic(LIVE_PRICE_USD), LIVE_AMOUNT_ATOMIC);
});

test("live offer matches Decision 6 + gateway paid-routes price", () => {
  const offer = loadLiveX402Offer();
  assert.equal(offer.amountUsd, "$0.005");
  assert.equal(offer.amountAtomic, "5000");
  assert.equal(offer.payTo, LIVE_PAY_TO);
  assert.equal(offer.endpointUrl, LIVE_PAID_MCP_URL);
  assert.equal(offer.network, "eip155:8453");
  assert.equal(offer.tools.length, 8);
  assert.deepEqual(offer.toolNames, [...DECISION_6_PAID_ALLOWED]);
  for (const tool of offer.tools) {
    assert.ok(tool.inputSchema);
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.length > 0);
  }
});

test("discovery services.json pricing and tools cannot drift from live offer", () => {
  const offer = loadLiveX402Offer();
  const services = readJson("apps/x402-discovery/content/services.json");
  const live = services.services.find((s) => s.id === "btc-insights");
  assert.ok(live);
  assert.equal(live.endpointUrl, offer.endpointUrl);
  assert.equal(pricingDriftError(live.pricing, offer), null);

  const contentTools = readJson(
    "apps/x402-discovery/content/tools/btc-insights-tools.json",
  );
  assert.equal(
    toolNamesDriftError(
      contentTools.tools.map((t) => t.name),
      offer,
    ),
    null,
  );
  assert.equal(contentTools.verifiedAgainst.productionToolsListCount, 8);

  const manifest = readJson(
    "apps/x402-discovery/src/generated/route-manifest.json",
  );
  assert.equal(toolNamesDriftError(manifest.toolNames, offer), null);
  assert.ok(manifest.paths.includes("/services.json"));
  assert.ok(manifest.paths.includes("/.well-known/x402"));
  assert.ok(manifest.paths.includes("/llms.txt"));
  assert.ok(manifest.paths.includes("/llms-full.txt"));
  assert.ok(manifest.paths.includes("/index.md"));
});

test("discovery generated surfaces advertise $0.005 / 5000 / 8 tools, not stale session SKUs", () => {
  const routes = read("apps/x402-discovery/src/generated/routes.mjs");
  assert.match(routes, /\$0\.005/);
  assert.match(routes, /["']5000["']/);
  assert.match(routes, /0x52d046b281e630aA20f89E7e82d9B1F5cBc0CaC4/);
  assert.doesNotMatch(routes, /\$0\.01 Exact USDC buys a 1-hour session/);
  assert.doesNotMatch(routes, /\$0\.001 per successful call/);
  assert.doesNotMatch(routes, /\b38 tools\b/);
  assert.match(routes, /Tools \(8\)/);
  for (const name of DECISION_6_PAID_ALLOWED) {
    assert.match(routes, new RegExp(`\\b${name}\\b`));
  }
});

test("rynocrypto-site install surfaces match live offer (no 38 / session SKU)", () => {
  const offer = loadLiveX402Offer();
  writeSiteOfferSnippet(offer);
  const installBody = read("apps/rynocrypto-site/content/install-body.html");
  const readme = read("apps/rynocrypto-site/content/plugin/README.md");
  const production = read(
    "apps/rynocrypto-site/content/plugin/docs/production-endpoints.md",
  );
  const offerSnippet = read(
    "apps/rynocrypto-site/content/generated/live-x402-offer.json",
  );

  for (const body of [installBody, readme, production, offerSnippet]) {
    assert.match(body, /\$0\.005/);
    assert.match(body, /5000/);
    assert.doesNotMatch(body, /\b38 tools\b/);
    assert.doesNotMatch(body, /1-hour session of 10/);
    assert.doesNotMatch(body, /\$0\.001 per/);
  }

  const snippet = JSON.parse(offerSnippet);
  assert.equal(snippet.amountAtomic, offer.amountAtomic);
  assert.equal(snippet.amountUsd, offer.amountUsd);
  assert.equal(toolNamesDriftError(snippet.toolNames, offer), null);
  assert.equal(snippet.endpointUrl, offer.endpointUrl);
  assert.equal(snippet.payTo, offer.payTo);

  // Public paid MCP must not advertise HI/canary tools as the callable set.
  assert.doesNotMatch(
    production,
    /Verified canary \/ paid-verify tool:\s*\n\s*- `get_network_hashrate`/,
  );
  for (const name of offer.toolNames) {
    assert.match(production, new RegExp(`\`${name}\``));
  }
});
