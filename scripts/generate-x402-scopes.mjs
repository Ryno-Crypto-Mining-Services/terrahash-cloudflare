#!/usr/bin/env node
/**
 * Generate apps/x402-gateway/config/scopes.yml from the local registry
 * registration mirror fixture + paid-routes.json (no network).
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mirrorPath = join(
  root,
  "apps/x402-gateway/fixtures/registry/registration-mirror.json",
);
const paidPath = join(root, "apps/x402-gateway/config/paid-routes.json");
const outPath = join(root, "apps/x402-gateway/config/scopes.yml");

const mirror = JSON.parse(await readFile(mirrorPath, "utf8"));
const paid = JSON.parse(await readFile(paidPath, "utf8"));

const mcpScopes = new Set();
const agentScopes = new Set();

for (const row of paid) {
  if (typeof row.requiredScope !== "string") {
    throw new Error(`paid-routes row missing requiredScope: ${row.slug}`);
  }
  if (!row.requiredScope.startsWith("mcp-servers-restricted/")) {
    throw new Error(`scope must be restricted: ${row.requiredScope}`);
  }
  if (row.requiredScope.includes("unrestricted")) {
    throw new Error(`unrestricted scope forbidden: ${row.requiredScope}`);
  }
  if (row.kind === "mcp") {
    mcpScopes.add(row.requiredScope);
  } else if (row.kind === "agent") {
    agentScopes.add(row.requiredScope);
  }
}

for (const entry of mirror.entries ?? []) {
  const slug = entry.slug;
  const row = paid.find((r) => r.slug === slug);
  if (!row) {
    throw new Error(`mirror slug ${slug} missing from paid-routes.json`);
  }
}

function yamlList(scopes) {
  if (scopes.length === 0) {
    return "[]";
  }
  return scopes.map((s) => `\n      - ${s}`).join("");
}

const mcp = [...mcpScopes].sort();
const agent = [...agentScopes].sort();

const doc = `# Generated from apps/x402-gateway/fixtures/registry/registration-mirror.json
# via scripts/generate-x402-scopes.mjs — do not hand-edit path scopes.
# Layer A Keycloak clients: x402-worker-mcp / x402-worker-agent
# Restricted path scopes only — never unrestricted/admin/registration.
#
# Service-account group → registry mapping: upstream maps
# mcp-servers-restricted → restricted/read|execute (AppSec #54 L3); live
# x402-worker-* token claims still UNVERIFIED (see keycloak.ts note).

version: 1
clients:
  x402-worker-mcp:
    grant_type: client_credentials
    preferred_auth: private_key_jwt
    fallback_auth: client_secret
    scopes:${yamlList(mcp) === "[]" ? " []" : yamlList(mcp)}
  x402-worker-agent:
    grant_type: client_credentials
    preferred_auth: private_key_jwt
    fallback_auth: client_secret
    scopes:${yamlList(agent) === "[]" ? " []" : yamlList(agent)}
notes:
  - Path scopes derived from registry fixture gatewayPath/slug.
  - Worker mint also requests optional mcp-gateway-web-obo-subject (not listed
    here; not a path scope) so registry OBO subject aud includes mcp-gateway-web.
  - Do not seed stock mcp-servers-restricted/read|execute for x402 path auth.
  - Live Keycloak client create/apply is Elvis-only (not performed by this repo).
`;

await writeFile(outPath, doc, "utf8");
console.log(`Wrote ${outPath}`);
