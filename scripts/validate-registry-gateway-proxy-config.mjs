import { readFile } from "node:fs/promises";

const configPath = new URL(
  "../apps/registry-gateway-proxy/wrangler.json",
  import.meta.url,
);
const config = JSON.parse(await readFile(configPath, "utf8"));

const expectedHost = "mcp-gateway.rynocrypto.com";

if (config.compatibility_date !== "2026-11-07") {
  throw new Error(
    "Update the registry-gateway-proxy compatibility-date assertion with a reviewed date.",
  );
}
if (config.main !== "src/index.ts") {
  throw new Error(
    "registry-gateway-proxy entrypoint must remain src/index.ts.",
  );
}
if (config.workers_dev !== false || config.routes) {
  throw new Error(
    "registry-gateway-proxy must stay workers_dev=false with no routes (service-binding only).",
  );
}
if (config.preview_urls !== false) {
  throw new Error(
    "registry-gateway-proxy must set preview_urls=false (service-binding only; no preview URLs).",
  );
}
const topHost = config.vars?.ALLOWED_REGISTRY_HOST;
if (topHost !== undefined && String(topHost).trim() !== "") {
  throw new Error(
    "registry-gateway-proxy top-level ALLOWED_REGISTRY_HOST must be unset/empty so wrangler dev fails closed (live host only in env.staging/production).",
  );
}
if (config.vars?.ORIGIN_BASE_URL !== undefined) {
  throw new Error("registry-gateway-proxy must not define ORIGIN_BASE_URL.");
}
const logs = config.observability?.logs;
// AppSec: console logs may persist for hop diagnosis, but invocation_logs
// must stay off — CF invocation events store request headers including
// X-TerraHash-Payment-Context / mcp-session-id (not covered by auth redaction).
if (
  logs?.enabled !== true ||
  logs?.invocation_logs !== false ||
  logs?.persist !== true
) {
  throw new Error(
    "registry-gateway-proxy must enable persisted console logs (enabled+persist) with invocation_logs=false (no request-header dumps); never log Authorization/body/Payment-Context in app code.",
  );
}

for (const environment of ["staging", "production"]) {
  const selected = config.env?.[environment];
  if (!selected) {
    throw new Error(`registry-gateway-proxy ${environment} env is required.`);
  }
  if (selected.account_id !== undefined) {
    throw new Error(
      `registry-gateway-proxy ${environment} must not commit account_id; deploy uses CLOUDFLARE_ACCOUNT_ID.`,
    );
  }
  if (selected.workers_dev !== false || selected.routes) {
    throw new Error(
      `registry-gateway-proxy ${environment} must stay workers_dev=false with no routes.`,
    );
  }
  if (selected.preview_urls !== false) {
    throw new Error(
      `registry-gateway-proxy ${environment} must set preview_urls=false.`,
    );
  }
  if (selected.vars?.ALLOWED_REGISTRY_HOST !== expectedHost) {
    throw new Error(
      `registry-gateway-proxy ${environment} ALLOWED_REGISTRY_HOST must be ${expectedHost}.`,
    );
  }
  if (selected.vars?.ORIGIN_BASE_URL !== undefined) {
    throw new Error(
      `registry-gateway-proxy ${environment} must not set ORIGIN_BASE_URL.`,
    );
  }
}

if (config.env?.staging?.name !== "terrahash-registry-gateway-proxy-staging") {
  throw new Error(
    "staging Worker name must be terrahash-registry-gateway-proxy-staging.",
  );
}
if (
  config.env?.production?.name !== "terrahash-registry-gateway-proxy-production"
) {
  throw new Error(
    "production Worker name must be terrahash-registry-gateway-proxy-production.",
  );
}

console.log(
  "registry-gateway-proxy configuration invariants are valid (service-binding target only).",
);
