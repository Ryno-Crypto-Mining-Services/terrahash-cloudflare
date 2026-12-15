import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import worker from "../src/worker.js";
import {
  DECISION_6_PAID_ALLOWED,
  HI_NEVER_SELLABLE_TOOLS,
  decision6PaidAllowlistError,
  descriptionMentionsHiTool,
} from "../../../scripts/lib/decision6-paid-tools.mjs";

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

test("discovery advertises Decision 6 paid allowlist only (count 8, no HI)", async () => {
  assert.equal(manifest.toolNames.length, 8);
  assert.equal(
    decision6PaidAllowlistError(manifest.toolNames),
    null,
    "manifest.toolNames must equal Decision 6 allowlist",
  );
  assert.deepEqual(manifest.toolNames, [...DECISION_6_PAID_ALLOWED]);

  const { BUILD_META } = await import("../src/generated/routes.mjs");
  assert.equal(BUILD_META.toolCount, 8);

  for (const name of HI_NEVER_SELLABLE_TOOLS) {
    assert.equal(
      manifest.toolNames.includes(name),
      false,
      `discovery must not advertise HI tool ${name}`,
    );
  }

  const card = JSON.parse(await text("/.well-known/mcp/server-card.json"));
  const cardNames = card.tools.map((t) => t.name);
  assert.equal(cardNames.length, 8);
  assert.deepEqual(cardNames, [...DECISION_6_PAID_ALLOWED]);
  for (const name of HI_NEVER_SELLABLE_TOOLS) {
    assert.equal(
      cardNames.includes(name),
      false,
      `server-card must not advertise HI tool ${name}`,
    );
  }
  for (const tool of card.tools) {
    assert.equal(
      descriptionMentionsHiTool(tool.description),
      false,
      `server-card description for ${tool.name} must not mention HI tools`,
    );
  }

  const skill = await text("/skill.md");
  assert.match(skill, /## Tools \(8\)/);
  for (const name of HI_NEVER_SELLABLE_TOOLS) {
    assert.doesNotMatch(
      skill,
      new RegExp(`\\b${name}\\b`),
      `skill.md must not list HI tool ${name}`,
    );
  }

  const catalog = JSON.parse(await text("/catalog.json"));
  const live = catalog.services.find((s) => s.id === "btc-insights");
  for (const tool of live.tools ?? []) {
    assert.equal(
      descriptionMentionsHiTool(tool.description),
      false,
      `catalog description for ${tool.name} must not mention HI tools`,
    );
  }
});

test("published agent card, skills index, and SKILL omit ASIC/hashprice/HI names", async () => {
  const surfaces = [
    [
      "/.well-known/agent-card.json",
      await text("/.well-known/agent-card.json"),
    ],
    ["/skills/index.json", await text("/skills/index.json")],
    ["/skill.md", await text("/skill.md")],
    [
      "/skills/terrahash-btc-insights/SKILL.md",
      await text("/skills/terrahash-btc-insights/SKILL.md"),
    ],
    ["/skills/SKILL.md", await text("/skills/SKILL.md")],
  ];

  for (const [path, body] of surfaces) {
    assert.doesNotMatch(
      body,
      /\bASIC\b/i,
      `${path} must not advertise ASIC (HI-only under Decision 6)`,
    );
    assert.doesNotMatch(
      body,
      /\bhashprice\b/i,
      `${path} must not advertise hashprice (HI-only under Decision 6)`,
    );
    for (const name of HI_NEVER_SELLABLE_TOOLS) {
      assert.doesNotMatch(
        body,
        new RegExp(`\\b${name}\\b`),
        `${path} must not mention HI tool ${name}`,
      );
    }
  }

  const card = JSON.parse(surfaces[0][1]);
  assert.match(card.summary, /Braiins Spot/i);
  assert.match(card.summary, /derivatives order book/i);
  assert.match(card.summary, /pool hashrate/i);
  assert.match(card.summary, /network overview/i);
  assert.doesNotMatch(card.summary, /\bASIC\b/i);
  assert.doesNotMatch(card.summary, /\bhashprice\b/i);

  const skill = surfaces[2][1];
  assert.match(skill, /Braiins Spot/i);
  assert.match(skill, /derivatives order book/i);
  assert.match(skill, /pool hashrate/i);
  assert.match(skill, /network overview/i);
});

test("discovery tool names sync to paid-routes btc-insights allowedTools", async () => {
  const paidRoutes = JSON.parse(
    await readFile(
      resolve(repoRoot, "apps/x402-gateway/config/paid-routes.json"),
      "utf8",
    ),
  );
  const route = paidRoutes.find(
    (entry) => entry.kind === "mcp" && entry.slug === "btc-insights",
  );
  assert.ok(route, "btc-insights paid route required");
  assert.deepEqual(
    route.allowedTools,
    [...DECISION_6_PAID_ALLOWED],
    "paid-routes allowlist must be Decision 6",
  );
  assert.deepEqual(
    manifest.toolNames,
    route.allowedTools,
    "discovery generated toolNames must equal paid-routes allowedTools (ordered)",
  );

  const local = JSON.parse(
    await readFile(
      resolve(root, "vendor/btc-insights-tool-names.json"),
      "utf8",
    ),
  );
  assert.deepEqual(local.tools, route.allowedTools);

  const content = JSON.parse(
    await readFile(
      resolve(root, "content/tools/btc-insights-tools.json"),
      "utf8",
    ),
  );
  assert.equal(content.verifiedAgainst.productionToolsListCount, 8);
  assert.deepEqual(
    content.tools.map((t) => t.name),
    route.allowedTools,
  );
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
