import { readFile } from "node:fs/promises";

const LIVE_PUBLIC_EDGE_WORKER = "terrahash-edge-gateway-public-staging";
const EXPECTED_ACCOUNT_ID = "e6537b26b3f9444de8e670aa4442fd6e";

const configPath = new URL(
  "../apps/edge-gateway/wrangler.json",
  import.meta.url,
);
const config = JSON.parse(await readFile(configPath, "utf8"));

if (config.compatibility_date !== "2026-11-07") {
  throw new Error(
    "Update the compatibility-date assertion with a reviewed date.",
  );
}
if (
  config.main !== "src/index.ts" ||
  config.assets?.run_worker_first !== true
) {
  throw new Error(
    "Worker-first routing and the expected Worker entrypoint are required.",
  );
}
if (
  config.assets?.directory !== "./public" ||
  config.assets?.binding !== "ASSETS"
) {
  throw new Error("The demo asset binding must remain explicitly configured.");
}
if (config.routes || config.workers_dev !== false) {
  throw new Error(
    "Routes and workers.dev must remain disabled in the default config.",
  );
}
if (config.keep_vars !== true) {
  throw new Error(
    "keep_vars must be true so Dashboard-managed ORIGIN_* vars survive deploy.",
  );
}

for (const environment of ["staging", "public-staging"]) {
  const selected = config.env?.[environment];
  const accountPlaceholder =
    selected?.account_id === "REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID";
  const namePlaceholder = selected?.name?.startsWith("setup-required-");
  const hasRoute =
    (Array.isArray(selected?.routes) && selected.routes.length > 0) ||
    (typeof selected?.routes === "string" && selected.routes.trim() !== "");
  const template = accountPlaceholder && namePlaceholder;
  if (
    accountPlaceholder !== namePlaceholder ||
    (template &&
      (selected?.workers_dev !== false || selected?.routes || hasRoute)) ||
    (!template &&
      (!/^[a-f0-9]{32}$/i.test(selected?.account_id ?? "") ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(selected?.name ?? "") ||
        selected.name.startsWith("setup-required-") ||
        !(selected?.workers_dev === true || hasRoute)))
  ) {
    throw new Error(
      `${environment} must be a complete inert template or an explicitly configured Worker environment.`,
    );
  }
}

const publicStaging = config.env?.["public-staging"];
if (!publicStaging) {
  throw new Error("public-staging env sketch is required for S7.");
}
if (publicStaging.vars?.ORIGIN_BASE_URL !== "") {
  throw new Error(
    "public-staging ORIGIN_BASE_URL must stay empty until founder sets origin.",
  );
}
if (publicStaging.vars?.EDGE_PRINCIPAL_ID !== "public-edge") {
  throw new Error(
    "public-staging must advertise EDGE_PRINCIPAL_ID=public-edge for S7 policy.",
  );
}
if (publicStaging.vars?.MONETIZATION_GATEWAY_MODE !== "allowlisted") {
  throw new Error(
    "public-staging must default MONETIZATION_GATEWAY_MODE=allowlisted.",
  );
}
if (publicStaging.workers_dev !== false) {
  throw new Error("public-staging must keep workers_dev=false.");
}

const production = config.env?.production;
if (!production) {
  throw new Error("production env is required for public edge deploy.");
}
if (production.name !== LIVE_PUBLIC_EDGE_WORKER) {
  throw new Error(
    `production must target live Worker ${LIVE_PUBLIC_EDGE_WORKER}.`,
  );
}
if (production.account_id !== EXPECTED_ACCOUNT_ID) {
  throw new Error(
    "production must target the rynocrypto.com zone account already used by x402.",
  );
}
if (production.workers_dev !== false) {
  throw new Error("production must keep workers_dev=false.");
}
if (production.routes) {
  throw new Error(
    "production must not declare routes; api.rynocrypto.com stays Dashboard-managed.",
  );
}
if (production.vars && "ORIGIN_BASE_URL" in production.vars) {
  throw new Error(
    "production must not ship ORIGIN_BASE_URL; Dashboard/BWS owns live origin config.",
  );
}
if (production.vars?.EDGE_PRINCIPAL_ID !== "public-edge") {
  throw new Error(
    "production must advertise EDGE_PRINCIPAL_ID=public-edge for S7 policy.",
  );
}
if (production.vars?.MONETIZATION_GATEWAY_MODE !== "allowlisted") {
  throw new Error(
    "production must default MONETIZATION_GATEWAY_MODE=allowlisted.",
  );
}

const worker = await readFile(
  new URL("../apps/edge-gateway/src/index.ts", import.meta.url),
  "utf8",
);
const originHelper = await readFile(
  new URL("../apps/edge-gateway/src/origin.ts", import.meta.url),
  "utf8",
);
const headerHelper = await readFile(
  new URL("../apps/edge-gateway/src/headers.ts", import.meta.url),
  "utf8",
);
const workerSurface = `${worker}\n${originHelper}\n${headerHelper}`;

for (const forbidden of [
  "globalThis.fetch",
  "fetch(request.url",
  "Access-Control-Allow-Origin",
]) {
  if (workerSurface.includes(forbidden)) {
    throw new Error(
      `Unexpected outbound, identity, or permissive-CORS behavior: ${forbidden}`,
    );
  }
}
// Origin auth uses a dedicated shared-secret header, never client Authorization.
if (/\bAuthorization\b/.test(workerSurface)) {
  throw new Error(
    "Worker must not set or forward Authorization; use X-Autopilot-Origin-Auth.",
  );
}
if (
  !worker.includes('url.pathname === "/healthz"') ||
  !worker.includes("crypto.randomUUID()")
) {
  throw new Error(
    "Health and server-generated correlation behavior are required.",
  );
}
if (
  !originHelper.includes("X-Autopilot-Origin-Auth") ||
  !headerHelper.includes("stripUntrustedIdentityHeaders")
) {
  throw new Error(
    "Authenticated origin forward requires header strip + origin auth helpers.",
  );
}
if (config.vars?.ORIGIN_BASE_URL !== "") {
  throw new Error(
    "Default ORIGIN_BASE_URL must stay empty so proxy stays off until configured.",
  );
}
if (config.vars?.MONETIZATION_GATEWAY_MODE !== "stub") {
  throw new Error(
    "Monetization Gateway mode must remain stub until S6 enablement.",
  );
}

console.log("Worker configuration and default-deny invariants are valid.");
