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
  "/gtm-bootstrap.js",
  "/favicon.ico",
  "/favicon.svg",
  "/skill.md",
  "/skills/index.json",
  "/skills/terrahash-btc-insights/SKILL.md",
  "/skills/SKILL.md",
  "/.well-known/skills/index.json",
  "/.well-known/mcp",
  "/.well-known/mcp/server-card.json",
  "/.well-known/agent-card.json",
  "/.well-known/api-catalog",
  "/.well-known/x402",
  "/agents.md",
  "/index.md",
  "/llms.txt",
  "/llms-full.txt",
  "/openapi.json",
  "/services.json",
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
    "/.well-known/x402",
    "/openapi.json",
    "/services.json",
    "/catalog.json",
  ]) {
    const res = await fetchPath(path);
    const json = JSON.parse(await res.text());
    assert.equal(typeof json, "object");
  }
});

test("live offer surfaces publish $0.005 / 5000 / eight tools / no session SKU", async () => {
  const pricing = await (await fetchPath("/pricing.md")).text();
  assert.match(pricing, /\$0\.005/);
  assert.match(pricing, /`5000`/);
  assert.doesNotMatch(pricing, /1-hour session/);
  assert.doesNotMatch(pricing, /\$0\.001 per/);

  const x402 = JSON.parse(await (await fetchPath("/.well-known/x402")).text());
  assert.deepEqual(x402.resources.map((r) => r.method).sort(), ["GET", "POST"]);
  for (const resource of x402.resources) {
    assert.equal(resource.accepts[0].amount, "5000");
    assert.equal(resource.accepts[0].maxAmountRequired, "5000");
    assert.equal(resource.accepts[0].payTo.endsWith("22C6"), true);
  }
  assert.equal(x402.tools.length, 8);

  const llms = await (await fetchPath("/llms.txt")).text();
  assert.match(llms, /\$0\.005/);
  assert.match(llms, /Tools \(8\)/);
  assert.doesNotMatch(llms, /\$0\.01 Exact/);

  const robots = await (await fetchPath("/robots.txt")).text();
  assert.match(robots, /Allow: \//);
  assert.match(robots, /GPTBot/);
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

test("HTML pages load GTM-KQ3Q5QKN bootstrap with gtm.start / event gtm.js", async () => {
  const bootstrap = await fetchPath("/gtm-bootstrap.js");
  assert.equal(bootstrap.status, 200);
  assert.match(
    bootstrap.headers.get("content-type") || "",
    /application\/javascript/,
  );
  const js = await bootstrap.text();
  assert.match(js, /"gtm\.start"/);
  assert.match(js, /event:\s*"gtm\.js"/);
  assert.match(js, /GTM-KQ3Q5QKN/);
  assert.match(js, /www\.googletagmanager\.com\/gtm\.js\?id=/);

  for (const path of [
    "/",
    "/pricing",
    "/docs",
    "/about",
    "/contact",
    "/privacy",
  ]) {
    const res = await fetchPath(path);
    const html = await res.text();
    assert.match(html, /<script src="\/gtm-bootstrap\.js"><\/script>/, path);
    assert.match(
      html,
      /googletagmanager\.com\/ns\.html\?id=GTM-KQ3Q5QKN/,
      path,
    );
    assert.match(html, /<link rel="icon" href="\/favicon\.svg"/, path);
  }
});

test("favicon.ico is a 32x32 ICO and favicon.svg is SVG", async () => {
  const ico = await fetchPath("/favicon.ico");
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get("content-type"), "image/x-icon");
  const bytes = new Uint8Array(await ico.arrayBuffer());
  assert.equal(bytes[0], 0);
  assert.equal(bytes[1], 0);
  assert.equal(bytes[2], 1);
  assert.equal(bytes[3], 0);
  assert.equal(bytes[4], 1);
  assert.equal(bytes[6], 32);
  assert.equal(bytes[7], 32);

  const svg = await fetchPath("/favicon.svg");
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get("content-type") || "", /image\/svg\+xml/);
  assert.match(await svg.text(), /<svg[\s\S]*<\/svg>/);
});
