/**
 * Assert wrangler.jsonc isolation invariants (supplemental acceptance).
 */
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const text = await readFile(resolve(root, "wrangler.jsonc"), "utf8");

const jsonish = text
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "")
  // Prettier may leave trailing commas in JSONC.
  .replace(/,(\s*[}\]])/g, "$1");
const config = JSON.parse(jsonish);

const errors = [];

if (config.name !== "terrahash-x402-discovery") {
  errors.push(`unexpected Worker name: ${config.name}`);
}

for (const key of [
  "kv_namespaces",
  "d1_databases",
  "r2_buckets",
  "durable_objects",
  "queues",
  "services",
  "ai",
  "vectorize",
  "analytics_engine_datasets",
  "unsafe",
  "vars",
  "secrets_store_secrets",
  "assets",
]) {
  if (config[key] !== undefined) {
    errors.push(`forbidden top-level binding/key present: ${key}`);
  }
}

if (!Array.isArray(config.routes) || config.routes.length !== 1) {
  errors.push("routes must be exactly one exact-hostname custom domain entry");
} else {
  const [route] = config.routes;
  if (
    route.pattern !== "discovery.rynocrypto.com" ||
    route.custom_domain !== true
  ) {
    errors.push(
      'route must be { pattern: "discovery.rynocrypto.com", custom_domain: true }',
    );
  }
  if (String(route.pattern).includes("*")) {
    errors.push("wildcard routes are forbidden");
  }
}

if (config.env) {
  errors.push("env blocks are not used for this discovery Worker yet");
}

if (config.workers_dev !== false) {
  errors.push("workers_dev must be false (custom-domain-only public origin)");
}

if (config.observability !== undefined) {
  errors.push(
    "observability must be omitted until Elvis approves edge telemetry for discovery",
  );
}

if (!text.includes("x402.rynocrypto.com")) {
  errors.push("wrangler.jsonc must document that x402 stays on the gateway");
}

if (errors.length) {
  console.error("assert-wrangler failed:\n- " + errors.join("\n- "));
  process.exit(1);
}

console.log(
  "assert-wrangler ok: name=terrahash-x402-discovery, custom domain=discovery.rynocrypto.com, no bindings",
);
