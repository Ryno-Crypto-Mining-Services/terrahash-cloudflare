import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNoOutboundFetch } from "./lib/forbid-outbound-fetch.mjs";

const configPath = new URL(
  "../apps/x402-gateway/wrangler.json",
  import.meta.url,
);
const config = JSON.parse(await readFile(configPath, "utf8"));

if (config.compatibility_date !== "2026-11-07") {
  throw new Error(
    "Update the x402 compatibility-date assertion with a reviewed date.",
  );
}
if (config.main !== "src/index.ts") {
  throw new Error("x402 Worker entrypoint must remain src/index.ts.");
}
if (config.assets) {
  throw new Error("x402 gateway must not serve static assets.");
}
if (config.routes || config.workers_dev !== false) {
  throw new Error(
    "Routes and workers.dev must remain disabled in the default x402 config.",
  );
}
if (config.vars?.MONETIZATION_GATEWAY_MODE !== "stub") {
  throw new Error(
    "x402 MONETIZATION_GATEWAY_MODE must remain stub until MG is founder-enabled.",
  );
}
if (config.vars?.X402_SETTLE_MODE !== "stub") {
  throw new Error(
    "x402 X402_SETTLE_MODE must default to stub (CDP Path B default-off).",
  );
}
if (config.vars?.X402_MAINNET_OPT_IN !== "false") {
  throw new Error(
    "x402 X402_MAINNET_OPT_IN must default to false until founder mainnet approval.",
  );
}
if (config.vars?.X402_PRODUCT_PRICE !== "$0.01") {
  throw new Error(
    "x402 X402_PRODUCT_PRICE must default to $0.01 (founder-approved Sepolia intro).",
  );
}
if (config.vars?.X402_PRODUCT_ENABLED !== "false") {
  throw new Error(
    "x402 X402_PRODUCT_ENABLED must default to false (product fail-closed).",
  );
}
if (config.vars?.X402_PRODUCT_DELIVERY_READY !== "false") {
  throw new Error(
    "x402 X402_PRODUCT_DELIVERY_READY must default to false until origin contract exists.",
  );
}
if (config.vars?.X402_PAID_MCP_BTC_INSIGHTS_ENABLED !== "false") {
  throw new Error(
    "x402 X402_PAID_MCP_BTC_INSIGHTS_ENABLED must default to false (paid MCP fail-closed).",
  );
}
if (config.vars?.X402_PAID_MCP_SESSION_SETTLE_ENABLED !== "false") {
  throw new Error(
    "x402 X402_PAID_MCP_SESSION_SETTLE_ENABLED must default to false (Gate 2 settle founder-gated).",
  );
}
if (config.vars?.X402_ENTITLEMENT_REPORT_ENABLED !== "false") {
  throw new Error(
    "x402 X402_ENTITLEMENT_REPORT_ENABLED must default to false (TA-218 fail closed).",
  );
}
if (config.vars?.X402_MCP_EVENT_STREAM_CHALLENGE_200 !== "false") {
  throw new Error(
    "x402 X402_MCP_EVENT_STREAM_CHALLENGE_200 must default to false (HTTP 402 challenge stays the default).",
  );
}
if (
  config.vars?.X402_SESSION_STORE_BACKEND !== undefined &&
  String(config.vars.X402_SESSION_STORE_BACKEND).toLowerCase() === "durable"
) {
  throw new Error(
    "x402 X402_SESSION_STORE_BACKEND must not default to durable (session ledger default-off).",
  );
}
if (config.durable_objects !== undefined) {
  throw new Error(
    "x402 durable_objects must stay unset in checked-in wrangler (SESSION_LEDGER default-off; enable only with Elvis yes).",
  );
}
if (config.vars?.SERVICE_NAME !== "x402-gateway") {
  throw new Error("x402 SERVICE_NAME must remain x402-gateway.");
}
if (config.vars?.ORIGIN_BASE_URL !== undefined) {
  throw new Error(
    "x402 gateway must not define ORIGIN_BASE_URL (no paid-origin proxy).",
  );
}

for (const secretName of [
  "CDP_API_KEY",
  "CDP_API_SECRET",
  "CDP_API_KEY_ID",
  "CDP_API_KEY_SECRET",
  "CDP_FACILITATOR_ENDPOINT",
  "PAY_TO_ADDRESS",
  "X402_PAY_TO",
  "X402_ENTITLEMENT_INTAKE_URL",
  "X402_ENTITLEMENT_SHARED_SECRET",
]) {
  if (config.vars?.[secretName] !== undefined) {
    throw new Error(
      `x402 must not put ${secretName} in Wrangler vars; use Worker secrets only.`,
    );
  }
}

const expectedAccount = "e6537b26b3f9444de8e670aa4442fd6e";
const canonicalPublicHostname = "x402.rynocrypto.com";
const forbiddenSecretVars = [
  "CDP_API_KEY",
  "CDP_API_SECRET",
  "CDP_API_KEY_ID",
  "CDP_API_KEY_SECRET",
  "CDP_FACILITATOR_ENDPOINT",
  "PAY_TO_ADDRESS",
  "X402_PAY_TO",
  "X402_ENTITLEMENT_INTAKE_URL",
  "X402_ENTITLEMENT_SHARED_SECRET",
];

/**
 * Production may declare exactly one Workers custom-domain route for the
 * canonical public hostname. workers.dev must stay enabled. Declaring the
 * route in git does not mutate Cloudflare until an authorized apply
 * (Dashboard custom domain preferred; wrangler deploy is a separate OK).
 */
function assertProductionPublicHostname(selected) {
  const routes = selected.routes;
  if (routes === undefined) {
    return;
  }
  if (!Array.isArray(routes) || routes.length !== 1) {
    throw new Error(
      "x402 production routes must be exactly one custom-domain entry for x402.rynocrypto.com.",
    );
  }
  const [route] = routes;
  if (
    typeof route !== "object" ||
    route === null ||
    route.pattern !== canonicalPublicHostname ||
    route.custom_domain !== true
  ) {
    throw new Error(
      'x402 production route must be { pattern: "x402.rynocrypto.com", custom_domain: true }.',
    );
  }
  if (route.zone_id !== undefined || route.zone_name !== undefined) {
    throw new Error(
      "x402 production custom domain must omit zone_id/zone_name (Wrangler resolves the zone).",
    );
  }
}

/**
 * Shared env invariants for staging + production.
 * Staging may declare the live Sepolia CDP arm in-repo (TA-239 / F-06) so
 * `wrangler deploy --keep-vars` does not clobber runtime config-keyed vars.
 * Production wrangler vars pin the live CDP/mainnet paid-MCP arm so a
 * `wrangler deploy --keep-vars` cannot reset settle/MCP flags to stub.
 * Product settle stays fail-closed. Staging stays Sepolia mint-smoke.
 */
function assertSharedEnvShape(environment, selected) {
  if (!selected) {
    throw new Error(`x402 ${environment} env is required.`);
  }
  if (selected.account_id !== expectedAccount) {
    throw new Error(
      `x402 ${environment} must target the rynocrypto.com zone account.`,
    );
  }
  if (selected.workers_dev !== true) {
    throw new Error(
      `x402 ${environment} must enable workers_dev for the DNS CNAME cutover pattern.`,
    );
  }
  if (environment === "staging" && selected.routes) {
    throw new Error(
      "x402 staging must not declare routes; use workers.dev only.",
    );
  }
  if (environment === "production") {
    assertProductionPublicHostname(selected);
  }
  if (selected.vars?.MONETIZATION_GATEWAY_MODE !== "stub") {
    throw new Error(
      `x402 ${environment} must keep MONETIZATION_GATEWAY_MODE=stub (MG still gated).`,
    );
  }
  if (
    environment !== "production" &&
    selected.vars?.X402_MAINNET_OPT_IN !== "false"
  ) {
    throw new Error(
      `x402 ${environment} must keep X402_MAINNET_OPT_IN=false until founder mainnet approval.`,
    );
  }
  if (environment === "production") {
    if (selected.vars?.X402_PRODUCT_PRICE !== "$0.005") {
      throw new Error(
        "x402 production must pin X402_PRODUCT_PRICE=$0.005 (live production pin).",
      );
    }
  } else if (selected.vars?.X402_PRODUCT_PRICE !== "$0.01") {
    throw new Error(`x402 ${environment} must keep X402_PRODUCT_PRICE=$0.01.`);
  }
  if (
    environment !== "production" &&
    selected.vars?.X402_ENTITLEMENT_REPORT_ENABLED !== "false"
  ) {
    throw new Error(
      `x402 ${environment} must keep X402_ENTITLEMENT_REPORT_ENABLED=false.`,
    );
  }
  if (selected.vars?.X402_MCP_EVENT_STREAM_CHALLENGE_200 !== "false") {
    throw new Error(
      `x402 ${environment} must keep X402_MCP_EVENT_STREAM_CHALLENGE_200=false (HTTP 200 event-stream challenge stays opt-in).`,
    );
  }
  if (environment !== "production") {
    if (
      selected.vars?.X402_SESSION_STORE_BACKEND !== undefined &&
      String(selected.vars.X402_SESSION_STORE_BACKEND).toLowerCase() ===
        "durable"
    ) {
      throw new Error(
        `x402 ${environment} must not set X402_SESSION_STORE_BACKEND=durable by default.`,
      );
    }
    if (selected.durable_objects !== undefined) {
      throw new Error(
        `x402 ${environment} must not declare durable_objects (SESSION_LEDGER default-off).`,
      );
    }
  }
  if (selected.vars?.ORIGIN_BASE_URL !== undefined) {
    throw new Error(`x402 ${environment} must not set ORIGIN_BASE_URL.`);
  }
  for (const secretName of forbiddenSecretVars) {
    if (selected.vars?.[secretName] !== undefined) {
      throw new Error(
        `x402 ${environment} must not put ${secretName} in Wrangler vars.`,
      );
    }
  }
}

const staging = config.env?.staging;
assertSharedEnvShape("staging", staging);
if (staging.vars?.X402_SETTLE_MODE !== "cdp") {
  throw new Error(
    "x402 staging must pin X402_SETTLE_MODE=cdp (checked-in Sepolia CDP arm; deploy still needs Elvis yes).",
  );
}
if (staging.vars?.X402_NETWORK !== "eip155:84532") {
  throw new Error(
    "x402 staging must pin X402_NETWORK=eip155:84532 (Base Sepolia; no mainnet).",
  );
}
if (staging.vars?.X402_PRICE !== "$0.001") {
  throw new Error(
    "x402 staging must pin X402_PRICE=$0.001 (Decision 2 ping hard-cap).",
  );
}
if (staging.vars?.X402_PRODUCT_ENABLED !== "true") {
  throw new Error(
    "x402 staging must pin X402_PRODUCT_ENABLED=true (align with live TA-239 arm).",
  );
}
if (staging.vars?.X402_PRODUCT_DELIVERY_READY !== "true") {
  throw new Error(
    "x402 staging must pin X402_PRODUCT_DELIVERY_READY=true (align with live TA-239 arm).",
  );
}
if (staging.vars?.X402_PAID_MCP_BTC_INSIGHTS_ENABLED !== "true") {
  throw new Error(
    "x402 staging must pin X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true (TA-303 mint smoke path).",
  );
}
if (staging.vars?.X402_PAID_MCP_SESSION_SETTLE_ENABLED !== "false") {
  throw new Error(
    "x402 staging must keep X402_PAID_MCP_SESSION_SETTLE_ENABLED=false until Elvis arms Gate 2 settle. Exact SKU isolation: paid MCP price must differ from ping (X402_PRICE=$0.001) and from product ($0.01 when armed) — btc-insights is $0.005 per tools/call (docs/x402-gateway.md).",
  );
}

const production = config.env?.production;
assertSharedEnvShape("production", production);
if (production.vars?.X402_SETTLE_MODE !== "cdp") {
  throw new Error(
    "x402 production must pin X402_SETTLE_MODE=cdp (live Path B arm; deploy still needs Elvis yes).",
  );
}
if (production.vars?.X402_NETWORK !== "eip155:8453") {
  throw new Error(
    "x402 production must keep X402_NETWORK=eip155:8453 (Base mainnet; requires MAINNET_OPT_IN).",
  );
}
if (production.vars?.X402_PRICE !== "$0.005") {
  throw new Error(
    "x402 production must pin X402_PRICE=$0.005 (live production pin).",
  );
}
if (production.vars?.X402_MAINNET_OPT_IN !== "true") {
  throw new Error(
    "x402 production must pin X402_MAINNET_OPT_IN=true (live mainnet Path B).",
  );
}
if (production.vars?.X402_PRODUCT_ENABLED !== "false") {
  throw new Error("x402 production must keep X402_PRODUCT_ENABLED=false.");
}
if (production.vars?.X402_PRODUCT_DELIVERY_READY !== "false") {
  throw new Error(
    "x402 production must keep X402_PRODUCT_DELIVERY_READY=false.",
  );
}
if (production.vars?.X402_PAID_MCP_BTC_INSIGHTS_ENABLED !== "true") {
  throw new Error(
    "x402 production must pin X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true (live paid MCP overlay).",
  );
}
if (production.vars?.X402_PAID_MCP_SESSION_SETTLE_ENABLED !== "true") {
  throw new Error(
    "x402 production must pin X402_PAID_MCP_SESSION_SETTLE_ENABLED=true (live session settle).",
  );
}
if (production.vars?.X402_ENTITLEMENT_REPORT_ENABLED !== "true") {
  throw new Error(
    "x402 production must pin X402_ENTITLEMENT_REPORT_ENABLED=true (live entitlement report).",
  );
}
if (production.vars?.X402_SESSION_STORE_BACKEND !== "durable") {
  throw new Error(
    "x402 production must pin X402_SESSION_STORE_BACKEND=durable (SESSION_LEDGER binding stays; request path does not debit).",
  );
}
const productionLedgerBindings = production.durable_objects?.bindings;
if (
  !Array.isArray(productionLedgerBindings) ||
  productionLedgerBindings.length !== 1
) {
  throw new Error(
    "x402 production must declare exactly one SESSION_LEDGER durable_objects binding.",
  );
}
const productionLedgerBinding = productionLedgerBindings[0];
if (
  productionLedgerBinding?.name !== "SESSION_LEDGER" ||
  productionLedgerBinding?.class_name !== "SessionLedgerDO"
) {
  throw new Error(
    "x402 production SESSION_LEDGER must bind class SessionLedgerDO.",
  );
}
const productionMigrations = production.migrations;
if (!Array.isArray(productionMigrations) || productionMigrations.length !== 1) {
  throw new Error(
    "x402 production must declare exactly one session-ledger-v1 Durable Object migration.",
  );
}
const productionMigration = productionMigrations[0];
if (productionMigration?.tag !== "session-ledger-v1") {
  throw new Error(
    "x402 production Durable Object migration tag must be session-ledger-v1.",
  );
}
const productionSqliteClasses = productionMigration?.new_sqlite_classes;
if (
  !Array.isArray(productionSqliteClasses) ||
  productionSqliteClasses.length !== 1 ||
  productionSqliteClasses[0] !== "SessionLedgerDO"
) {
  throw new Error(
    "x402 production migration must new_sqlite_classes SessionLedgerDO (fail closed without the class).",
  );
}

if (config.env?.staging?.name !== "terrahash-x402-gateway-staging") {
  throw new Error(
    "staging Worker name must be terrahash-x402-gateway-staging.",
  );
}
if (config.env?.production?.name !== "terrahash-x402-gateway-production") {
  throw new Error(
    "production Worker name must be terrahash-x402-gateway-production.",
  );
}

function assertInvocationLogsOff(label, observability) {
  const logs = observability?.logs;
  if (
    logs?.enabled !== true ||
    logs?.persist !== true ||
    logs?.invocation_logs !== false
  ) {
    throw new Error(
      `${label} must persist console logs (logs.enabled and logs.persist) with invocation_logs=false so Workers Logs do not store Payment-Signature or X-Payment.`,
    );
  }
}

assertInvocationLogsOff("x402 default", config.observability);
assertInvocationLogsOff("x402 staging", config.env?.staging?.observability);
assertInvocationLogsOff(
  "x402 production",
  config.env?.production?.observability,
);

const srcDir = new URL("../apps/x402-gateway/src/", import.meta.url);
const srcFiles = (await readdir(srcDir)).filter((name) => name.endsWith(".ts"));
const sources = new Map();
for (const name of srcFiles) {
  sources.set(name, await readFile(new URL(name, srcDir), "utf8"));
}

const entry = sources.get("index.ts");
if (!entry) {
  throw new Error("x402 Worker entrypoint src/index.ts is required.");
}

for (const [name, source] of sources) {
  assertNoOutboundFetch(source, `apps/x402-gateway/src/${name}`);
}

const universalForbidden = [
  "Access-Control-Allow-Origin",
  "ORIGIN_BASE_URL",
  "ORIGIN_AUTH_SECRET",
  "buildOriginRequest",
  "return fetch(request)",
  "return fetch(url",
  "x402.org/facilitator",
];

for (const forbidden of universalForbidden) {
  for (const [name, source] of sources) {
    if (source.includes(forbidden)) {
      throw new Error(
        `x402 Worker must not include facilitator/proxy/CORS surface: ${forbidden} in ${name}`,
      );
    }
  }
}

// Binding names / CDP tokens belong only in Path B modules — not entry/health/response.
const cdpOnlyFiles = new Set(["cdp.ts", "env.ts"]);
for (const token of ["CDP_", "PAY_TO_ADDRESS", "X402_PAY_TO"]) {
  for (const [name, source] of sources) {
    if (cdpOnlyFiles.has(name)) {
      continue;
    }
    if (source.includes(token)) {
      throw new Error(
        `x402 non-CDP source ${name} must not reference ${token} (keep binding names in env.ts/cdp.ts).`,
      );
    }
  }
}

if (
  !entry.includes('url.pathname === "/healthz"') ||
  !entry.includes("crypto.randomUUID()")
) {
  throw new Error(
    "x402 health and server-generated correlation behavior are required.",
  );
}
const identifiesService = [...sources.values()].some((source) =>
  source.includes("x402-gateway"),
);
if (!identifiesService) {
  throw new Error("x402 health payload must identify service x402-gateway.");
}
if (!sources.has("cdp.ts") || !sources.has("env.ts")) {
  throw new Error("x402 Path B modules (cdp.ts, env.ts) are required.");
}
if (!sources.get("env.ts")?.includes("api.cdp.coinbase.com/platform/v2/x402")) {
  throw new Error("x402 must pin the CDP facilitator endpoint allowlist.");
}
if (!sources.get("cdp.ts")?.includes("@coinbase/x402")) {
  throw new Error("x402 Path B must use @coinbase/x402 facilitator config.");
}
if (!sources.get("env.ts")?.includes("PAID_PING_ROUTE")) {
  throw new Error(
    "x402 Path B routes must define method-prefixed PAID_PING_ROUTE (GET /path).",
  );
}
if (
  !sources.get("discovery.ts")?.includes("declareDiscoveryExtension") ||
  !sources.get("cdp.ts")?.includes("buildPaidPingRouteConfig")
) {
  throw new Error(
    "x402 Path B must declare Bazaar discovery metadata via discovery.ts.",
  );
}
if (!sources.get("cdp.ts")?.includes("initialize(")) {
  throw new Error(
    "x402 Path B must initialize the resource server once before serving.",
  );
}
if (!sources.get("cdp.ts")?.includes("PAID_PRODUCT_PATH")) {
  throw new Error(
    "x402 Path B must fail-close the proposed product path without settlement.",
  );
}
if (!sources.get("env.ts")?.includes("DEFAULT_PRODUCT_PRICE")) {
  throw new Error(
    "x402 must define DEFAULT_PRODUCT_PRICE distinct from diagnostic ping price.",
  );
}
if (
  !sources.has("settle-evidence.ts") ||
  !sources.has("settle-evidence-mapper.ts") ||
  !sources.has("entitlement-client.ts") ||
  !sources.has("entitlement-report.ts")
) {
  throw new Error(
    "x402 must ship TA-218 settle-evidence DTO/mapper + default-off entitlement client/report wire.",
  );
}
if (!sources.get("settle-evidence.ts")?.includes("from_facilitator_receipt")) {
  throw new Error(
    "x402 settle-evidence module must document Autopilot from_facilitator_receipt sealing.",
  );
}
if (sources.get("entitlement-client.ts")?.includes("PAYMENT-CONTEXT")) {
  throw new Error(
    "x402 entitlement client must not mint or reference MG PAYMENT-CONTEXT for CDP.",
  );
}
if (sources.get("entitlement-report.ts")?.includes("PAYMENT-CONTEXT")) {
  throw new Error(
    "x402 entitlement report must not mint or reference MG PAYMENT-CONTEXT for CDP.",
  );
}
if (!sources.get("cdp.ts")?.includes("attachProductEntitlementReporter")) {
  throw new Error(
    "x402 Path B must attach product entitlement reporter (Gate 2 / F-02 wire).",
  );
}
const discoverySource = sources.get("discovery.ts") ?? "";
if (discoverySource.includes("hashrate_eh_s")) {
  throw new Error(
    "x402 public product discovery example must not include HI-derived hashrate_eh_s (Option B).",
  );
}
if (
  !discoverySource.includes("freshness_limit_seconds") ||
  !discoverySource.includes("source_timestamp")
) {
  throw new Error(
    "x402 product discovery example must declare source_timestamp and freshness_limit_seconds.",
  );
}

// --- Registry session MVP: price table + registry mirror + scopes.yml ---
const paidRoutesPath = new URL(
  "../apps/x402-gateway/config/paid-routes.json",
  import.meta.url,
);
const mirrorPath = new URL(
  "../apps/x402-gateway/fixtures/registry/registration-mirror.json",
  import.meta.url,
);
const scopesPath = new URL(
  "../apps/x402-gateway/config/scopes.yml",
  import.meta.url,
);

const paidRoutes = JSON.parse(await readFile(paidRoutesPath, "utf8"));
if (!Array.isArray(paidRoutes) || paidRoutes.length === 0) {
  throw new Error("paid-routes.json must be a non-empty array.");
}

const requiredRowFields = [
  "slug",
  "kind",
  "price",
  "network",
  "enabled",
  "gatewayPath",
  "sessionWindowSeconds",
  "sessionCallCap",
  "sessionRateLimit",
  "requiredScope",
];

for (const [index, row] of paidRoutes.entries()) {
  for (const field of requiredRowFields) {
    if (row[field] === undefined || row[field] === null || row[field] === "") {
      throw new Error(`paid-routes[${index}] missing required field ${field}`);
    }
  }
  if (row.kind !== "mcp" && row.kind !== "agent") {
    throw new Error(`paid-routes[${index}].kind must be mcp|agent`);
  }
  if (typeof row.enabled !== "boolean") {
    throw new Error(`paid-routes[${index}].enabled must be boolean`);
  }
  if (row.enabled === true && config.env?.production) {
    // Production fail-closed: enabled rows require explicit founder opt-in var.
    if (config.env.production.vars?.X402_PAID_ROUTES_OPT_IN !== "true") {
      throw new Error(
        `paid-routes[${index}] enabled=true forbidden in production without X402_PAID_ROUTES_OPT_IN=true`,
      );
    }
  }
  if (
    typeof row.requiredScope !== "string" ||
    !row.requiredScope.startsWith("mcp-servers-restricted/") ||
    row.requiredScope.includes("unrestricted")
  ) {
    throw new Error(
      `paid-routes[${index}].requiredScope must be path-scoped mcp-servers-restricted/*`,
    );
  }
  if (
    row.network === "eip155:8453" &&
    config.vars?.X402_MAINNET_OPT_IN !== "true"
  ) {
    // Mainnet price rows require the same mainnet opt-in as CDP.
    if (row.enabled) {
      throw new Error(
        `paid-routes[${index}] mainnet enabled row requires X402_MAINNET_OPT_IN=true`,
      );
    }
  }
  for (const n of [
    "sessionWindowSeconds",
    "sessionCallCap",
    "sessionRateLimit",
  ]) {
    if (!Number.isInteger(row[n]) || row[n] <= 0) {
      throw new Error(`paid-routes[${index}].${n} must be a positive integer`);
    }
  }
  if (
    row.kind === "mcp" &&
    row.slug === "btc-insights" &&
    row.price !== "$0.005"
  ) {
    throw new Error(
      `paid-routes[${index}] btc-insights must be Exact $0.005 per tools/call (got ${row.price}).`,
    );
  }
}

const mirror = JSON.parse(await readFile(mirrorPath, "utf8"));
if (!Array.isArray(mirror.entries)) {
  throw new Error("registration-mirror.json must have entries[]");
}
for (const entry of mirror.entries) {
  const row = paidRoutes.find(
    (r) => r.slug === entry.slug && r.kind === entry.kind,
  );
  if (!row) {
    throw new Error(
      `registry mirror slug ${entry.kind}/${entry.slug} missing from paid-routes.json`,
    );
  }
  if (entry.gatewayPath && entry.gatewayPath !== row.gatewayPath) {
    throw new Error(
      `gatewayPath mismatch for ${entry.slug}: paid-routes=${row.gatewayPath} mirror=${entry.gatewayPath}`,
    );
  }
  if (entry.price && entry.price !== row.price) {
    throw new Error(
      `price mismatch for ${entry.slug}: paid-routes=${row.price} mirror=${entry.price}`,
    );
  }
}

const scopesYml = await readFile(scopesPath, "utf8");
if (
  !scopesYml.includes("x402-worker-mcp") ||
  !scopesYml.includes("x402-worker-agent")
) {
  throw new Error(
    "scopes.yml must declare x402-worker-mcp and x402-worker-agent",
  );
}
const scopeLines = [...scopesYml.matchAll(/^\s+-\s+(mcp-[^\s]+)\s*$/gm)].map(
  (m) => m[1],
);
for (const scope of scopeLines) {
  if (
    scope.includes("unrestricted") ||
    scope.includes("admin") ||
    scope.includes("registration") ||
    !scope.startsWith("mcp-servers-restricted/")
  ) {
    throw new Error(
      `scopes.yml grants forbidden or non-restricted scope: ${scope}`,
    );
  }
}
if (/mcp-registry-admin/.test(scopesYml)) {
  throw new Error("scopes.yml must not mention mcp-registry-admin grants");
}
for (const row of paidRoutes) {
  if (row.kind === "mcp" && !scopesYml.includes(row.requiredScope)) {
    throw new Error(
      `scopes.yml missing mcp scope ${row.requiredScope} (run scripts/generate-x402-scopes.mjs)`,
    );
  }
}

if (config.vars?.REGISTRY_GATEWAY_BASE_URL !== undefined) {
  throw new Error(
    "REGISTRY_GATEWAY_BASE_URL must not be committed in default Wrangler vars (env.production pins the live allowlist).",
  );
}
if (config.vars?.KEYCLOAK_ISSUER !== undefined) {
  throw new Error(
    "KEYCLOAK_ISSUER must not be committed in default Wrangler vars (env.production pins the live issuer).",
  );
}
if (config.vars?.KEYCLOAK_TOKEN_URL !== undefined) {
  throw new Error(
    "KEYCLOAK_TOKEN_URL must not be committed in default Wrangler vars (env.production pins the live token URL).",
  );
}

const productionPaidMcpIssuer =
  "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway";
const productionPaidMcpTokenUrl =
  "https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token";
const productionPaidMcpRegistryBase = "https://mcp-gateway.rynocrypto.com";

if (production.vars?.KEYCLOAK_ISSUER !== productionPaidMcpIssuer) {
  throw new Error(
    "x402 production must pin KEYCLOAK_ISSUER to the live mcp-gateway realm (paid MCP private_key_jwt aud).",
  );
}
if (production.vars?.KEYCLOAK_TOKEN_URL !== productionPaidMcpTokenUrl) {
  throw new Error(
    "x402 production must pin KEYCLOAK_TOKEN_URL to the live mcp-gateway token endpoint.",
  );
}
if (
  production.vars?.REGISTRY_GATEWAY_BASE_URL !== productionPaidMcpRegistryBase
) {
  throw new Error(
    "x402 production must pin REGISTRY_GATEWAY_BASE_URL to the live mcp-gateway allowlist.",
  );
}

/** TA-345 staging REGISTRY_GATEWAY service binding pin (mint-smoke unused). */
const stagingServices = staging.services;
if (!Array.isArray(stagingServices) || stagingServices.length !== 1) {
  throw new Error(
    "x402 staging must declare exactly one services[] entry for REGISTRY_GATEWAY.",
  );
}
const stagingRegistryService = stagingServices[0];
if (
  stagingRegistryService?.binding !== "REGISTRY_GATEWAY" ||
  stagingRegistryService?.service !== "terrahash-registry-gateway-proxy-staging"
) {
  throw new Error(
    "x402 staging REGISTRY_GATEWAY must pin service terrahash-registry-gateway-proxy-staging.",
  );
}

/** Production paid MCP: same-host Keycloak/registry requires the Fetcher pin. */
const productionServices = production.services;
if (!Array.isArray(productionServices) || productionServices.length !== 1) {
  throw new Error(
    "x402 production must declare exactly one services[] entry for REGISTRY_GATEWAY.",
  );
}
const productionRegistryService = productionServices[0];
if (
  productionRegistryService?.binding !== "REGISTRY_GATEWAY" ||
  productionRegistryService?.service !==
    "terrahash-registry-gateway-proxy-production"
) {
  throw new Error(
    "x402 production REGISTRY_GATEWAY must pin service terrahash-registry-gateway-proxy-production.",
  );
}
if (config.services !== undefined) {
  throw new Error(
    "x402 default config must not declare REGISTRY_GATEWAY services (env-scoped only).",
  );
}

if (!sources.has("session-handler.ts") || !sources.has("paid-routes.ts")) {
  throw new Error(
    "x402 session MVP modules (session-handler, paid-routes) are required.",
  );
}
if (
  !entry.includes("REGISTRY_GATEWAY_BASE_URL") &&
  !entry.includes("registryGatewayBaseUrl")
) {
  throw new Error(
    "x402 entry must wire allowlisted registry gateway base URL.",
  );
}

const sync = spawnSync(
  process.execPath,
  [
    join(
      dirname(fileURLToPath(import.meta.url)),
      "sync-btc-insights-tools.mjs",
    ),
    "--check",
  ],
  { stdio: "inherit" },
);
if (sync.status !== 0) {
  throw new Error(
    "btc-insights tools snapshot drifted from the vendored artifact.",
  );
}

console.log(
  "x402 gateway Worker configuration, Path B default-off, and registry session MVP invariants are valid.",
);
