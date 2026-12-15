import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import worker from "../src/worker.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(root, "../..");
const manifest = JSON.parse(
  await readFile(resolve(root, "src/generated/route-manifest.json"), "utf8"),
);

async function text(path) {
  const res = await worker.fetch(
    new Request(`https://discovery.rynocrypto.com${path}`),
  );
  assert.equal(res.status, 200, path);
  return res.text();
}

test("site tool names match gateway vendor + upstream snapshot names", async () => {
  const vendor = JSON.parse(
    await readFile(
      resolve(
        repoRoot,
        "apps/x402-gateway/vendor/btc-insights-mcp-server/tools-list.json",
      ),
      "utf8",
    ),
  );
  const local = JSON.parse(
    await readFile(
      resolve(root, "vendor/btc-insights-tool-names.json"),
      "utf8",
    ),
  );
  const vendorNames = vendor.tools.map((t) => t.name).sort();
  const siteNames = [...manifest.toolNames].sort();
  assert.deepEqual(siteNames, vendorNames);
  assert.deepEqual([...local.tools].sort(), vendorNames);
  assert.equal(siteNames.length, 38);
});

test("existing-service paid URL appears only as data (services.json / generated content)", async () => {
  const services = await readFile(
    resolve(root, "content/services.json"),
    "utf8",
  );
  assert.match(services, /x402\.rynocrypto\.com\/v1\/paid\/mcp\/btc-insights/);
  const workerSrc = await readFile(resolve(root, "src/worker.js"), "utf8");
  assert.doesNotMatch(workerSrc, /x402\.rynocrypto\.com/);
  // Worker export is `async fetch(request)` — forbid outbound fetch calls.
  assert.doesNotMatch(workerSrc, /\bawait\s+fetch\s*\(/);
  assert.doesNotMatch(workerSrc, /\bfetch\s*\(\s*['"`]/);
});

test("canonical origin is discovery.rynocrypto.com in sitemap/llms/well-known", async () => {
  assert.equal(manifest.siteOrigin, "https://discovery.rynocrypto.com");
  const sitemap = await text("/sitemap.xml");
  assert.match(sitemap, /https:\/\/discovery\.rynocrypto\.com\//);
  assert.doesNotMatch(sitemap, /https:\/\/x402\.rynocrypto\.com\//);
  const llms = await text("/llms.txt");
  assert.match(llms, /https:\/\/discovery\.rynocrypto\.com/);
  const card = JSON.parse(await text("/.well-known/mcp/server-card.json"));
  assert.equal(card.homepage, "https://discovery.rynocrypto.com/");
  assert.equal(
    card.serverUrl,
    "https://x402.rynocrypto.com/v1/paid/mcp/btc-insights",
  );
});

test("landing page and llms/agents/skill links resolve on this site", async () => {
  const bodies = [
    await text("/"),
    await text("/llms.txt"),
    await text("/agents.md"),
    await text("/skill.md"),
  ].join("\n");

  const sitePaths = new Set(manifest.paths);
  const missing = [];
  const re = /https:\/\/discovery\.rynocrypto\.com(\/[^\s)"'\]]*)/g;
  let match;
  while ((match = re.exec(bodies))) {
    let path;
    try {
      path = new URL(match[0]).pathname;
    } catch {
      missing.push(match[0]);
      continue;
    }
    if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
    if (!sitePaths.has(path)) missing.push(path);
  }
  const home = await text("/");
  const rel = [...home.matchAll(/href="(\/[^"#?]*)"/g)].map((m) => m[1]);
  for (const path of rel) {
    const normalized =
      path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
    if (!sitePaths.has(normalized)) missing.push(normalized);
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("services schema validates services.json shape", async () => {
  const services = JSON.parse(
    await readFile(resolve(root, "content/services.json"), "utf8"),
  );
  const schema = JSON.parse(
    await readFile(resolve(root, "schemas/services.schema.json"), "utf8"),
  );
  assert.equal(schema.type, "object");
  assert.ok(services.site?.name);
  assert.ok(Array.isArray(services.services));
  const live = services.services.find((s) => s.id === "btc-insights");
  const planned = services.services.find(
    (s) => s.id === "terrahash-autopilot-agents",
  );
  assert.equal(live.status, "live");
  assert.equal(planned.status, "planned");
  assert.equal(planned.endpointUrl, null);
  assert.equal(planned.pricing, null);
});

test("redirect desired-state file exists and is exact-/ only", async () => {
  const redirect = JSON.parse(
    await readFile(
      resolve(repoRoot, "infra/cloudflare/x402-root-redirect.json"),
      "utf8",
    ),
  );
  assert.equal(redirect.phase, "http_request_dynamic_redirect");
  assert.equal(redirect.status, "not_applied");
  assert.match(redirect.rule.expression, /http\.request\.uri\.path eq "\/"/);
  assert.match(redirect.rule.expression, /GET/);
  assert.match(redirect.rule.expression, /HEAD/);
  assert.equal(
    redirect.rule.action_parameters.from_value.target_url.value,
    "https://discovery.rynocrypto.com/",
  );
  assert.equal(redirect.rule.action_parameters.from_value.status_code, 302);
  assert.equal(
    redirect.rule.action_parameters.from_value.preserve_query_string,
    false,
  );
});
