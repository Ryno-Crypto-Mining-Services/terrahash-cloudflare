import { readFile } from "node:fs/promises";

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
if (config.vars?.SERVICE_NAME !== "x402-gateway") {
  throw new Error("x402 SERVICE_NAME must remain x402-gateway.");
}
if (config.vars?.ORIGIN_BASE_URL !== undefined) {
  throw new Error(
    "x402 gateway must not define ORIGIN_BASE_URL (no paid-origin proxy).",
  );
}

const expectedAccount = "e6537b26b3f9444de8e670aa4442fd6e";

for (const environment of ["staging", "production"]) {
  const selected = config.env?.[environment];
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
  if (selected.routes) {
    throw new Error(
      `x402 ${environment} must not declare routes in-repo; use custom domain or workers.dev CNAME.`,
    );
  }
  if (selected.vars?.MONETIZATION_GATEWAY_MODE !== "stub") {
    throw new Error(
      `x402 ${environment} must keep MONETIZATION_GATEWAY_MODE=stub (MG still gated).`,
    );
  }
  if (selected.vars?.ORIGIN_BASE_URL !== undefined) {
    throw new Error(`x402 ${environment} must not set ORIGIN_BASE_URL.`);
  }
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

const worker = await readFile(
  new URL("../apps/x402-gateway/src/index.ts", import.meta.url),
  "utf8",
);

// Allow the required Worker handler `async fetch(`; forbid outbound calls.
if (/\bawait\s+fetch\s*\(|(?<!async\s)\bfetch\s*\(\s*['"`]/.test(worker)) {
  throw new Error(
    "x402 Worker must not call fetch (no origin proxy / facilitator).",
  );
}

for (const forbidden of [
  "Access-Control-Allow-Origin",
  "ORIGIN_BASE_URL",
  "ORIGIN_AUTH_SECRET",
  "x402.org/facilitator",
  "CDP_",
  "PAY_TO_ADDRESS",
  "buildOriginRequest",
]) {
  if (worker.includes(forbidden)) {
    throw new Error(
      `x402 Worker must not include facilitator/proxy/CORS surface: ${forbidden}`,
    );
  }
}
if (
  !worker.includes('url.pathname === "/healthz"') ||
  !worker.includes("crypto.randomUUID()")
) {
  throw new Error(
    "x402 health and server-generated correlation behavior are required.",
  );
}
if (!worker.includes("x402-gateway")) {
  throw new Error("x402 health payload must identify service x402-gateway.");
}

console.log("x402 gateway Worker configuration and stub invariants are valid.");
