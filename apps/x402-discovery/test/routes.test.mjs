import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import worker from "../src/worker.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await readFile(resolve(root, "src/generated/route-manifest.json"), "utf8"),
);

const REQUIRED = [
  "/",
  "/pricing",
  "/about",
  "/contact",
  "/privacy",
  "/docs",
  "/skill.md",
  "/skills/index.json",
  "/skills/terrahash-btc-insights/SKILL.md",
  "/skills/SKILL.md",
  "/.well-known/skills/index.json",
  "/.well-known/mcp",
  "/.well-known/mcp/server-card.json",
  "/.well-known/agent-card.json",
  "/.well-known/api-catalog",
  "/agents.md",
  "/llms.txt",
  "/openapi.json",
  "/catalog.json",
  "/pricing.md",
  "/robots.txt",
  "/sitemap.xml",
];

async function fetchPath(path, method = "GET") {
  return worker.fetch(new Request(`https://discovery.test${path}`, { method }));
}

test("every required route returns 200 with expected content-type family", async () => {
  for (const path of REQUIRED) {
    const res = await fetchPath(path);
    assert.equal(res.status, 200, path);
    const ct = res.headers.get("content-type") || "";
    const expected = manifest.contentTypes[path];
    assert.ok(expected, `manifest missing ${path}`);
    assert.equal(ct, expected, path);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
});

test("HEAD works; POST/OPTIONS return 405; never 402", async () => {
  const head = await fetchPath("/llms.txt", "HEAD");
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const post = await fetchPath("/llms.txt", "POST");
  assert.equal(post.status, 405);

  const options = await fetchPath("/llms.txt", "OPTIONS");
  assert.equal(options.status, 405);

  for (const path of [
    "/buy",
    "/quote",
    "/status",
    "/v1/paid/mcp/btc-insights",
  ]) {
    const res = await fetchPath(path, "GET");
    assert.equal(res.status, 404, path);
    assert.notEqual(res.status, 402);
  }

  const postBuy = await fetchPath("/buy", "POST");
  assert.equal(postBuy.status, 405);
  assert.notEqual(postBuy.status, 402);
});

test("OAuth well-known routes are omitted (x402 client auth, not OAuth)", async () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server",
  ]) {
    const res = await fetchPath(path);
    assert.equal(res.status, 404, path);
  }
});

test("JSON discovery documents parse", async () => {
  for (const path of [
    "/skills/index.json",
    "/.well-known/mcp/server-card.json",
    "/.well-known/agent-card.json",
    "/.well-known/api-catalog",
    "/openapi.json",
    "/catalog.json",
  ]) {
    const res = await fetchPath(path);
    const json = JSON.parse(await res.text());
    assert.equal(typeof json, "object");
  }
});

test("agent card does not claim Autopilot capabilities", async () => {
  const res = await fetchPath("/.well-known/agent-card.json");
  const card = JSON.parse(await res.text());
  assert.ok(Array.isArray(card.skills));
  for (const skill of card.skills || []) {
    assert.ok(!String(skill.id).toLowerCase().includes("autopilot"));
    assert.ok(!String(skill.name).toLowerCase().includes("autopilot"));
  }
  // Planned Autopilot service must not appear as a skill id.
  assert.ok(
    !(card.skills || []).some((s) => s.id === "terrahash-autopilot-agents"),
  );
});

test("catalog marks Autopilot as planned with no endpoint/tools/pricing", async () => {
  const res = await fetchPath("/catalog.json");
  const catalog = JSON.parse(await res.text());
  const planned = catalog.services.find(
    (s) => s.id === "terrahash-autopilot-agents",
  );
  assert.ok(planned);
  assert.equal(planned.status, "planned");
  assert.equal(planned.endpointUrl, null);
  assert.deepEqual(planned.tools, []);
  assert.equal(planned.pricing, null);
});
