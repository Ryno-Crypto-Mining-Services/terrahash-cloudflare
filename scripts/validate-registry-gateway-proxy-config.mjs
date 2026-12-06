import { readFile } from "node:fs/promises";

const configPath = new URL(
  "../apps/registry-gateway-proxy/wrangler.json",
  import.meta.url,
);
const config = JSON.parse(await readFile(configPath, "utf8"));

const expectedAccount = "e6537b26b3f9444de8e670aa4442fd6e";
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
if (
  logs?.enabled !== false ||
  logs?.invocation_logs !== false ||
  logs?.persist !== false
) {
  throw new Error(
    "registry-gateway-proxy must keep Workers observability logs disabled until telemetry is approved (Authorization-bearing hops).",
  );
}

for (const environment of ["staging", "production"]) {
  const selected = config.env?.[environment];
  if (!selected) {
    throw new Error(`registry-gateway-proxy ${environment} env is required.`);
  }
  if (selected.account_id !== expectedAccount) {
    throw new Error(
      `registry-gateway-proxy ${environment} must target Proton account ${expectedAccount}.`,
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
