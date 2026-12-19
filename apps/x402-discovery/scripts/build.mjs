/**
 * Build-time generator: services.json → route catalog (no runtime DB).
 * Adding a service = registry entry + optional tools JSON + rebuild.
 */
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DECISION_6_PAID_ALLOWED } from "../../../scripts/lib/decision6-paid-tools.mjs";
import {
  GTM_BOOTSTRAP_JS,
  GTM_HEAD_SNIPPET,
  GTM_NOSCRIPT_SNIPPET,
} from "../../../scripts/lib/gtm-tracking.mjs";
import {
  LIVE_FOOTER_LINKS,
  LIVE_PAID_MCP_URL,
  livePricingRecord,
  loadLivePaidTools,
  loadLiveX402Offer,
  pricingDriftError,
  toolNamesDriftError,
} from "../../../scripts/lib/x402-live-offer.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = resolve(root, "../..");
const generatedDir = join(root, "src", "generated");

/** Canonical public origin for this discovery Worker (Elvis 2026-12-14). */
const SITE_ORIGIN = "https://discovery.rynocrypto.com";

const EXTERNAL_ALLOWED = new Set([
  LIVE_PAID_MCP_URL,
  "https://developers.cloudflare.com/agents/tools/payments/x402/",
  "https://github.com/x402-foundation/x402",
  "https://www.rynocrypto.com/",
  "https://rynocrypto.com/",
  "https://x.com/TerraHashIntel",
  "https://www.moltbook.com/u/ryno_cryptoclaw",
  "https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/issues",
  "https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/discussions",
  "mailto:contact@rynocrypto.com",
]);

function abs(path) {
  if (!path.startsWith("/")) throw new Error(`path must be absolute: ${path}`);
  return SITE_ORIGIN + (path === "/" ? "/" : path);
}

function esc(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function loadJson(path) {
  return readFile(path, "utf8").then((t) => JSON.parse(t));
}

function assertServices(servicesDoc) {
  if (!servicesDoc?.site || !Array.isArray(servicesDoc.services)) {
    throw new Error("services.json missing site/services");
  }
  for (const svc of servicesDoc.services) {
    if (svc.status === "planned") {
      if (svc.endpointUrl) {
        throw new Error(`planned service ${svc.id} must not have endpointUrl`);
      }
      if (svc.pricing) {
        throw new Error(`planned service ${svc.id} must not have pricing`);
      }
    }
    if (svc.status === "live" && !svc.endpointUrl) {
      throw new Error(`live service ${svc.id} requires endpointUrl`);
    }
  }
}

/**
 * Paid btc-insights discovery catalog is the shared live x402 offer
 * (gateway Decision 6 allowlist + schemas). Not a second hand-kept list.
 */
function loadTools(svc) {
  if (!svc.toolsCatalogPath) return [];
  if (svc.id === "btc-insights") {
    return loadLivePaidTools();
  }
  throw new Error(
    `unexpected toolsCatalogPath for ${svc.id}; only btc-insights is generated from the live offer`,
  );
}

function assertLiveOfferAligned(live, tools) {
  const offer = loadLiveX402Offer();
  if (live.endpointUrl !== offer.endpointUrl) {
    throw new Error(
      `services.json endpointUrl ${live.endpointUrl} !== live offer ${offer.endpointUrl}`,
    );
  }
  const priceErr = pricingDriftError(live.pricing, offer);
  if (priceErr) {
    throw new Error(`services.json pricing drift: ${priceErr}`);
  }
  const toolsErr = toolNamesDriftError(
    tools.map((t) => t.name),
    offer,
  );
  if (toolsErr) {
    throw new Error(`discovery tools drift: ${toolsErr}`);
  }
  // Keep services.json pricing fields identical to the SoT record.
  live.pricing = livePricingRecord(offer);
}

function pageShell({ title, body, description, canonicalPath = "/" }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${esc(abs(canonicalPath))}" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="icon" href="/favicon.ico" sizes="32x32" />
  <link rel="stylesheet" href="/site.css" />
  ${GTM_HEAD_SNIPPET}
</head>
<body>
  ${GTM_NOSCRIPT_SNIPPET}
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <a class="brand" href="/">TerraHash</a>
    <nav aria-label="Site">
      <a href="/">Home</a>
      <a href="/pricing">Pricing</a>
      <a href="/docs">Docs</a>
      <a href="/about">About</a>
      <a href="/contact">Contact</a>
      <a href="/privacy">Privacy</a>
    </nav>
  </header>
  <main id="main">${body}</main>
  <footer class="site-footer">
    <p>TerraHash · Ryno Crypto Mining Services · Read-only advisory · No miner control</p>
    <p class="footer-links">${LIVE_FOOTER_LINKS.map(
      (link) =>
        `<a href="${esc(link.href)}" rel="noopener noreferrer">${esc(link.label)}</a>`,
    ).join(" · ")}</p>
    <p><a href="/llms.txt">llms.txt</a> · <a href="/llms-full.txt">llms-full.txt</a> · <a href="/index.md">index.md</a> · <a href="/agents.md">agents.md</a> · <a href="/skill.md">skill.md</a> · <a href="/services.json">services.json</a> · <a href="/catalog.json">catalog.json</a> · <a href="/.well-known/x402">.well-known/x402</a></p>
  </footer>
</body>
</html>
`;
}

const SITE_CSS = `/* TerraHash x402 discovery — restrained industrial palette */
:root {
  --bg0: #0f1412;
  --bg1: #17201c;
  --ink: #e8efe9;
  --muted: #9bb0a3;
  --accent: #c4a35a;
  --line: #2a3a32;
  --live: #3d9a6a;
  --planned: #8a7a4a;
  --font-display: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
  --font-body: "IBM Plex Sans", "Segoe UI", sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, monospace;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  color: var(--ink);
  font-family: var(--font-body);
  background:
    radial-gradient(1200px 600px at 10% -10%, #24352c 0%, transparent 55%),
    radial-gradient(900px 500px at 100% 0%, #2a2418 0%, transparent 50%),
    linear-gradient(180deg, var(--bg0), var(--bg1) 40%, #101612);
  line-height: 1.55;
}
.skip { position: absolute; left: -9999px; }
.skip:focus { left: 1rem; top: 1rem; background: #000; color: #fff; padding: .5rem; z-index: 9; }
.site-header, .site-footer, main { width: min(960px, calc(100% - 2rem)); margin-inline: auto; }
.site-header {
  display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between;
  gap: 1rem; padding: 1.5rem 0 1rem; border-bottom: 1px solid var(--line);
}
.brand {
  font-family: var(--font-display); font-size: 1.85rem; letter-spacing: .02em;
  color: var(--ink); text-decoration: none; font-weight: 600;
}
nav { display: flex; flex-wrap: wrap; gap: .9rem; }
nav a { color: var(--muted); text-decoration: none; font-size: .95rem; }
nav a:hover { color: var(--accent); }
main { padding: 2rem 0 3rem; }
.hero h1 {
  font-family: var(--font-display); font-size: clamp(2rem, 5vw, 3rem);
  font-weight: 600; margin: 0 0 .4rem; letter-spacing: .01em;
}
.hero .tagline { color: var(--muted); font-size: 1.1rem; max-width: 40rem; }
.section { margin-top: 2.5rem; }
.section h2 {
  font-family: var(--font-display); font-size: 1.45rem; margin: 0 0 .75rem;
  border-bottom: 1px solid var(--line); padding-bottom: .35rem;
}
.badge {
  display: inline-block; font-size: .75rem; letter-spacing: .04em; text-transform: uppercase;
  padding: .15rem .45rem; border: 1px solid var(--line); border-radius: 2px;
}
.badge.live { color: var(--live); border-color: var(--live); }
.badge.planned { color: var(--planned); border-color: var(--planned); }
.service {
  padding: 1rem 0; border-bottom: 1px solid var(--line);
}
.service h3 { margin: 0 0 .35rem; font-size: 1.15rem; }
.mono, code { font-family: var(--font-mono); font-size: .9em; }
ul.plain { padding-left: 1.1rem; }
ul.plain li { margin: .35rem 0; }
a { color: var(--accent); }
.cta-row { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1rem; }
.cta {
  display: inline-block; padding: .55rem .9rem; border: 1px solid var(--accent);
  color: var(--bg0); background: var(--accent); text-decoration: none; font-weight: 600;
}
.cta.secondary { background: transparent; color: var(--accent); }
.prompt {
  background: #0b100e; border: 1px solid var(--line); padding: 1rem; overflow-x: auto;
  white-space: pre-wrap; font-family: var(--font-mono); font-size: .85rem;
}
.site-footer {
  border-top: 1px solid var(--line); padding: 1.5rem 0 2.5rem; color: var(--muted); font-size: .9rem;
}
.site-footer a { color: var(--muted); }
.footer-links { display: flex; flex-wrap: wrap; gap: .35rem .75rem; }
.tools-grid { columns: 2; column-gap: 2rem; }
@media (max-width: 700px) { .tools-grid { columns: 1; } }
.tools-grid li { break-inside: avoid; margin: .25rem 0; }
.tool-card {
  border-top: 1px solid var(--line); padding: 1rem 0; break-inside: avoid;
}
.tool-card h3 { margin: 0 0 .35rem; font-size: 1.05rem; font-family: var(--font-mono); }
.tool-card p { margin: .35rem 0; color: var(--muted); }
.quickstart-steps { padding-left: 1.2rem; }
.quickstart-steps li { margin: .55rem 0; }
`;

function toolExampleJson(tool) {
  const args =
    tool.example && Object.keys(tool.example).length > 0 ? tool.example : {};
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool.name, arguments: args },
  };
}

function buildHome(site, services, live, liveTools) {
  const serviceBlocks = services
    .map((svc) => {
      const badge =
        svc.status === "live"
          ? `<span class="badge live">live</span>`
          : `<span class="badge planned">coming soon</span>`;
      const endpoint = svc.endpointUrl
        ? `<p class="mono">Endpoint: <code>${esc(svc.endpointUrl)}</code></p>`
        : `<p class="mono">Endpoint: none (planned)</p>`;
      return `<article class="service">
  <h3>${esc(svc.name)} ${badge}</h3>
  <p>${esc(svc.summary)}</p>
  ${endpoint}
</article>`;
    })
    .join("\n");

  const toolList = liveTools
    .map((t) => `<li><code>${esc(t.name)}</code></li>`)
    .join("");

  const toolCards = liveTools
    .map((t) => {
      const example = JSON.stringify(toolExampleJson(t), null, 2);
      const required =
        t.required?.length > 0
          ? `Required: ${t.required.map((r) => `<code>${esc(r)}</code>`).join(", ")}`
          : "No required arguments.";
      return `<article class="tool-card" id="tool-${esc(t.name)}">
  <h3><code>${esc(t.name)}</code></h3>
  <p>${esc(t.description)}</p>
  <p class="mono">${required}</p>
  <p>Example unpaid <code>tools/call</code> (expect HTTP 402, then pay and retry):</p>
  <pre class="prompt">${esc(example)}</pre>
</article>`;
    })
    .join("\n");

  const p = live.pricing;
  const body = `
<section class="hero">
  <p class="eyebrow mono">${esc(site.brand)} · x402 discovery</p>
  <h1>${esc(site.brand)}</h1>
  <p class="tagline">${esc(site.tagline)}</p>
  <div class="cta-row">
    <a class="cta" href="/skill.md">Agent skill</a>
    <a class="cta secondary" href="/docs">Docs</a>
    <a class="cta secondary" href="/index.md">Plain markdown</a>
  </div>
</section>

<section class="section" id="quickstart">
  <h2>Quickstart (402 → pay → retry)</h2>
  <ol class="quickstart-steps">
    <li>POST JSON-RPC to <code class="mono">${esc(live.endpointUrl)}</code> with <code>Accept: application/json, text/event-stream</code>.</li>
    <li>Call free methods first: <code>initialize</code>, <code>tools/list</code>, <code>ping</code> (and <code>server/discover</code> when supported).</li>
    <li>POST an unpaid <code>tools/call</code> with a real <code>params.name</code> from the eight-tool catalog below.</li>
    <li>Receive HTTP <strong>402</strong> with a <code>PAYMENT-REQUIRED</code> challenge: Exact <code>${esc(p.amountAtomic)}</code> atomic USDC (<code>${esc(p.amountUsd)}</code>) on <code>${esc(p.network)}</code>, payTo <code>${esc(p.payTo)}</code>.</li>
    <li>Pay, then <strong>retry the same JSON-RPC body</strong> with the payment header from the challenge. Do not invent prices, sessions, or tools.</li>
  </ol>
  <p>${esc(p.sessionNote)}</p>
</section>

<section class="section" id="for-humans">
  <h2>For humans</h2>
  <p>Give an agent this skill and endpoint, then paste the suggested prompt.</p>
  <ul class="plain">
    <li>Skill: <a href="/skills/terrahash-btc-insights/SKILL.md"><code>/skills/terrahash-btc-insights/SKILL.md</code></a></li>
    <li>Service URL: <code class="mono">${esc(live.endpointUrl)}</code></li>
  </ul>
  <p>Suggested prompt:</p>
  <pre class="prompt">${esc(site.suggestedAgentPrompt)}</pre>
</section>

<section class="section" id="services">
  <h2>Services</h2>
  ${serviceBlocks}
</section>

<section class="section" id="what-agents-can-do">
  <h2>What agents can do</h2>
  <p>Exactly <strong>${liveTools.length}</strong> public paid tools on this MCP. More capabilities are planned through TerraHash Autopilot agents; they are not publicly callable here.</p>
  <ul class="tools-grid plain">${toolList}</ul>
</section>

<section class="section" id="tool-examples">
  <h2>Per-tool examples</h2>
  <p>Schemas and examples are sourced from the gateway paid tool catalog. Each unpaid call should 402; after payment, retry unchanged.</p>
  ${toolCards}
</section>

<section class="section" id="x402-flow">
  <h2>x402 payment flow</h2>
  <ol>
    <li>POST an unpaid <code>tools/call</code> to the paid MCP endpoint.</li>
    <li>Receive HTTP 402 with a <code>PAYMENT-REQUIRED</code> header (x402 v2 Exact).</li>
    <li>Retry the same body with a payment header; do not change the JSON-RPC payload.</li>
    <li>Each successful <code>tools/call</code> needs its own payment — there is no session token or call bundle.</li>
  </ol>
  <p>Specs: <a href="https://developers.cloudflare.com/agents/tools/payments/x402/">Cloudflare x402</a>, <a href="https://github.com/x402-foundation/x402">x402 foundation</a>.</p>
</section>

<section class="section" id="discovery">
  <h2>Discovery links</h2>
  <ul class="plain">
    <li><a href="/llms.txt">llms.txt</a></li>
    <li><a href="/llms-full.txt">llms-full.txt</a></li>
    <li><a href="/index.md">index.md</a> (plain markdown twin of this page)</li>
    <li><a href="/agents.md">agents.md</a></li>
    <li><a href="/skill.md">skill.md</a></li>
    <li><a href="/skills/index.json">skills/index.json</a></li>
    <li><a href="/.well-known/x402">.well-known/x402</a></li>
    <li><a href="/.well-known/mcp/server-card.json">MCP server card</a></li>
    <li><a href="/.well-known/agent-card.json">A2A agent card</a></li>
    <li><a href="/.well-known/api-catalog">api-catalog</a></li>
    <li><a href="/openapi.json">openapi.json</a></li>
    <li><a href="/services.json">services.json</a></li>
    <li><a href="/catalog.json">catalog.json</a></li>
    <li><a href="/pricing.md">pricing.md</a></li>
  </ul>
</section>

<section class="section" id="install">
  <h2>MCP and skills install notes</h2>
  <p>Point an MCP client at the paid streamable-HTTP URL above. Use free <code>tools/list</code> first. Install the skill markdown for host agents that load Agent Skills. This site does not process payments or hold keys.</p>
</section>
`;

  return pageShell({
    title: `${site.brand} · x402 discovery`,
    description: site.tagline,
    body,
    canonicalPath: "/",
  });
}

function buildSimplePage(site, { title, heading, paragraphs, canonicalPath }) {
  const body = `
<section class="hero"><h1>${esc(heading)}</h1></section>
<section class="section">${paragraphs.map((p) => `<p>${p}</p>`).join("\n")}</section>
`;
  return pageShell({
    title: `${title} · ${site.brand}`,
    description: heading,
    body,
    canonicalPath,
  });
}

function buildPricingHtml(site, live) {
  const p = live.pricing;
  const body = `
<section class="hero"><h1>Pricing</h1><p class="tagline">Verified from production 402 challenges and gateway code. May change.</p></section>
<section class="section">
  <h2>${esc(live.name)}</h2>
  <ul class="plain">
    <li>Scheme: <code>${esc(p.scheme)}</code></li>
    <li>Network: <code>${esc(p.network)}</code> (Base mainnet)</li>
    <li>Asset: ${esc(p.asset)} (<code>${esc(p.assetAddress)}</code>)</li>
    <li>Amount: <code>${esc(p.amountAtomic)}</code> atomic (${esc(p.amountUsd)})</li>
    <li>payTo: <code>${esc(p.payTo)}</code></li>
    <li>Display: ${esc(p.display)}</li>
  </ul>
  <p>${esc(p.sessionNote)}</p>
  <p><a href="/pricing.md">pricing.md</a> is the machine-readable twin.</p>
</section>
<section class="section">
  <h2>Planned services</h2>
  <p>TerraHash Autopilot Agents: no pricing until live.</p>
</section>
`;
  return pageShell({
    title: `Pricing · ${site.brand}`,
    description: "x402 Exact USDC pricing for TerraHash paid MCP",
    body,
    canonicalPath: "/pricing",
  });
}

function buildDocsHtml(site, live) {
  const body = `
<section class="hero"><h1>Docs</h1><p class="tagline">Discovery-only documentation. Settlement happens on the existing gateway.</p></section>
<section class="section">
  <h2>Paid MCP</h2>
  <ul class="plain">
    <li>POST <code>${esc(live.endpointUrl)}</code></li>
    <li>Free: <code>server/discover</code>, <code>tools/list</code>, <code>initialize</code>, <code>ping</code></li>
    <li>Paid: <code>tools/call</code> → HTTP 402 + <code>PAYMENT-REQUIRED</code> until Exact USDC is presented</li>
  </ul>
</section>
<section class="section">
  <h2>Safety</h2>
  <p>Read-only advisory data. No miner/pool/power/firmware/trading/treasury/withdrawal control.</p>
</section>
<section class="section">
  <h2>More</h2>
  <ul class="plain">
    <li><a href="/agents.md">agents.md</a></li>
    <li><a href="/skill.md">skill.md</a></li>
    <li><a href="/openapi.json">openapi.json</a></li>
  </ul>
</section>
`;
  return pageShell({
    title: `Docs · ${site.brand}`,
    description: site.tagline,
    body,
    canonicalPath: "/docs",
  });
}

function pricingMarkdown(live) {
  const p = live.pricing;
  return `# Pricing

> Current verified terms for ${live.name}. Flat per-call Exact only; do not invent session or bundle prices.

## BTC Insights MCP (\`tools/call\`)

| Field | Value |
| --- | --- |
| Scheme | \`${p.scheme}\` |
| Network | \`${p.network}\` |
| Asset | ${p.asset} (\`${p.assetAddress}\`) |
| Amount | \`${p.amountAtomic}\` atomic (${p.amountUsd}) |
| payTo | \`${p.payTo}\` |
| Endpoint | \`${live.endpointUrl}\` |
| Session | none — each \`tools/call\` pays again |

${p.sessionNote}

## Planned

TerraHash Autopilot Agents: no pricing published.
`;
}

function skillMarkdown(site, live, tools) {
  const toolLines = tools
    .map((t) => `- \`${t.name}\` — ${t.description.split("\n")[0]}`)
    .join("\n");
  return `---
name: terrahash-btc-insights
description: Read-only Bitcoin mining insights MCP over x402 Exact USDC on Base. Free tools/list; paid tools/call.
---

# TerraHash BTC Insights

Origin discovery site paths are relative to this host. The paid MCP endpoint is external:

\`${live.endpointUrl}\`

## When to use

- User asks for Braiins Spot market data, Luxor derivatives order book, Luxor pool hashrate, or Bitcoin network overview via TerraHash / Ryno.
- Agent needs an x402-gated MCP streamable-HTTP tool catalog limited to the eight Decision 6 paid tools.

## When not to use

- Miner/pool control, power, firmware, trading, treasury, or withdrawals.
- Autopilot agents (planned only; no callable endpoint yet).

## Suggested prompt

${site.suggestedAgentPrompt}

## Protocol

1. POST JSON-RPC to the endpoint (Accept \`application/json, text/event-stream\`).
2. Free methods: ${(live.freeMethods || []).map((m) => `\`${m}\``).join(", ")}.
3. Paid method: \`tools/call\` → HTTP 402 + \`PAYMENT-REQUIRED\` (x402 v2 Exact, ${live.pricing.amountUsd} / ${live.pricing.amountAtomic} atomic USDC on \`${live.pricing.network}\`, payTo \`${live.pricing.payTo}\`).
4. Retry with the same body and a payment header. Do not invent tools or prices.

## Tools (${tools.length})

${toolLines}

## Safety

${(live.safety || []).map((s) => `- ${s}`).join("\n")}

## Discovery on this site

- [${abs("/llms.txt")}](${abs("/llms.txt")})
- [${abs("/agents.md")}](${abs("/agents.md")})
- [${abs("/pricing.md")}](${abs("/pricing.md")})
- [${abs("/openapi.json")}](${abs("/openapi.json")})
- [${abs("/.well-known/mcp/server-card.json")}](${abs("/.well-known/mcp/server-card.json")})
`;
}

function agentsMarkdown(site, live, tools) {
  const links = [
    "/",
    "/index.md",
    "/llms.txt",
    "/llms-full.txt",
    "/skill.md",
    "/skills/index.json",
    "/skills/terrahash-btc-insights/SKILL.md",
    "/.well-known/x402",
    "/.well-known/mcp",
    "/.well-known/mcp/server-card.json",
    "/.well-known/agent-card.json",
    "/.well-known/api-catalog",
    "/openapi.json",
    "/services.json",
    "/catalog.json",
    "/pricing.md",
    "/pricing",
    "/docs",
    "/about",
    "/contact",
    "/privacy",
    "/robots.txt",
    "/sitemap.xml",
  ];
  return `# TerraHash Agents Guide

Use this guide when integrating agents with TerraHash x402-consumable services.

Canonical origin: \`${SITE_ORIGIN}\`

## Core discovery

${links.map((p) => `- [${abs(p)}](${abs(p)})`).join("\n")}

## Live service

- Name: ${live.name}
- Endpoint (external): \`${live.endpointUrl}\`
- Transport: ${live.transport}
- Tools: ${tools.length} (must match paid-routes Decision 6 allowlist)
- Price: ${live.pricing.amountUsd} / ${live.pricing.amountAtomic} atomic Exact USDC on \`${live.pricing.network}\` per \`tools/call\` (no session)
- Auth: x402 Exact USDC — not OAuth for clients

## Quickstart

1. Unpaid \`tools/call\` → HTTP 402
2. Pay Exact USDC on Base
3. Retry the same body with the payment header

## Planned

- TerraHash Autopilot Agents: coming soon — no capabilities claimed.

## Safety

Read-only advisory. No miner/pool/power/firmware/trading/treasury/withdrawal control.
`;
}

function llmsTxt(site, live, tools) {
  return `# terrahash-x402

> ${site.tagline}

Canonical origin: ${SITE_ORIGIN}

## Discovery

- [Home](${abs("/")}): human landing page
- [Plain markdown](${abs("/index.md")}): semantic twin for agents
- [Full llms](${abs("/llms-full.txt")}): tools, schemas, examples
- [OpenAPI](${abs("/openapi.json")}): discovery OpenAPI for the paid MCP surface
- [Services](${abs("/services.json")}): service registry (source shape)
- [Catalog](${abs("/catalog.json")}): service registry view
- [Pricing](${abs("/pricing.md")}): verified Exact USDC terms
- [Agents](${abs("/agents.md")}): agent integration guide
- [Skill](${abs("/skill.md")}): agent skill entrypoint
- [Skills index](${abs("/skills/index.json")})
- [x402 well-known](${abs("/.well-known/x402")})
- [MCP server card](${abs("/.well-known/mcp/server-card.json")})
- [A2A agent card](${abs("/.well-known/agent-card.json")})
- [API catalog](${abs("/.well-known/api-catalog")})

## Live MCP

- Endpoint: ${live.endpointUrl}
- Free: server/discover, tools/list, initialize, ping
- Paid: tools/call (${live.pricing.amountUsd} / ${live.pricing.amountAtomic} atomic Exact USDC on ${live.pricing.network}; payTo ${live.pricing.payTo})
- No session token — each tools/call pays again
- Tools (${tools.length}): ${tools.map((t) => t.name).join(", ")}

## Quickstart

1. POST unpaid tools/call → HTTP 402 PAYMENT-REQUIRED
2. Pay Exact USDC on Base
3. Retry the same JSON-RPC body with the payment header

## Planned

- TerraHash Autopilot Agents: coming soon (not publicly callable here)

## Safety

Read-only advisory estimates only. No facility control or payments execution on this discovery Worker.
`;
}

function llmsFullTxt(site, live, tools) {
  const toolBlocks = tools
    .map((t) => {
      const example = JSON.stringify(toolExampleJson(t), null, 2);
      const schema = JSON.stringify(t.inputSchema ?? {}, null, 2);
      return `### \`${t.name}\`

${t.description}

Required: ${
        t.required?.length
          ? t.required.map((r) => `\`${r}\``).join(", ")
          : "(none)"
      }

Input schema:

\`\`\`json
${schema}
\`\`\`

Example tools/call (unpaid → 402 → pay → retry):

\`\`\`json
${example}
\`\`\`
`;
    })
    .join("\n");

  return `${llmsTxt(site, live, tools)}
## Tool catalog (${tools.length})

${toolBlocks}
`;
}

function indexMarkdown(site, live, tools) {
  const p = live.pricing;
  const toolLines = tools
    .map((t) => {
      const example = JSON.stringify(toolExampleJson(t));
      return `### \`${t.name}\`

${t.description}

\`\`\`json
${example}
\`\`\`
`;
    })
    .join("\n");

  return `# ${site.brand} x402 discovery

${site.tagline}

Canonical origin: ${SITE_ORIGIN}

## Quickstart (402 → pay → retry)

1. POST JSON-RPC to \`${live.endpointUrl}\`
2. Free methods: ${(live.freeMethods || []).map((m) => `\`${m}\``).join(", ")}
3. Unpaid \`tools/call\` → HTTP 402 + \`PAYMENT-REQUIRED\`
4. Pay Exact \`${p.amountAtomic}\` atomic USDC (${p.amountUsd}) on \`${p.network}\` to \`${p.payTo}\`
5. Retry the **same** JSON-RPC body with the payment header

${p.sessionNote}

## Public tools (${tools.length})

Exactly eight publicly callable paid tools. More capabilities are planned through TerraHash Autopilot agents.

${toolLines}

## Machine-readable

- [llms.txt](${abs("/llms.txt")})
- [llms-full.txt](${abs("/llms-full.txt")})
- [services.json](${abs("/services.json")})
- [openapi.json](${abs("/openapi.json")})
- [.well-known/x402](${abs("/.well-known/x402")})
- [MCP server card](${abs("/.well-known/mcp/server-card.json")})
`;
}

function wellKnownX402(live, tools) {
  const accepts = [
    {
      scheme: live.pricing.scheme,
      network: live.pricing.network,
      amount: live.pricing.amountAtomic,
      maxAmountRequired: live.pricing.amountAtomic,
      asset: live.pricing.assetAddress,
      payTo: live.pricing.payTo,
      resource: live.endpointUrl,
      description: `${live.pricing.amountUsd} Exact USDC per tools/call (no session)`,
    },
  ];
  // SealKeeper probes GET and POST on the paid MCP URL; declare both.
  const resourceBase = {
    url: live.endpointUrl,
    description: live.summary,
    mimeType: "application/json",
    accepts,
  };
  return {
    x402Version: 2,
    description:
      "Discovery descriptor for TerraHash paid BTC Insights MCP. Settlement is on the gateway, not this Worker.",
    resources: [
      { ...resourceBase, method: "GET" },
      { ...resourceBase, method: "POST" },
    ],
    freeMethods: live.freeMethods,
    paidMethods: live.paidMethods,
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      example: t.example,
    })),
    discovery: {
      origin: SITE_ORIGIN,
      llmsTxt: abs("/llms.txt"),
      llmsFullTxt: abs("/llms-full.txt"),
      openapi: abs("/openapi.json"),
      services: abs("/services.json"),
      mcpServerCard: abs("/.well-known/mcp/server-card.json"),
      skill: abs("/skill.md"),
    },
  };
}

function openApi(live, tools) {
  const properties = {};
  for (const t of tools) {
    properties[t.name] = {
      ...t.inputSchema,
      description: t.description.split("\n")[0],
      example: t.example,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "TerraHash x402 paid MCP (discovery view)",
      version: "1.0.0",
      summary: live.summary,
      description:
        "Discovery OpenAPI for the existing paid MCP endpoint. This document is published by the discovery Worker; settlement remains on the gateway. Flat $0.005 Exact USDC per tools/call; no session.",
    },
    servers: [
      {
        url: "https://x402.rynocrypto.com",
        description: "Existing x402 gateway (not this Worker)",
      },
    ],
    paths: {
      "/v1/paid/mcp/btc-insights": {
        post: {
          operationId: "btcInsightsMcp",
          summary: "MCP streamable-HTTP JSON-RPC",
          description:
            "Free methods: server/discover, tools/list, initialize, ping. Paid: tools/call returns 402 PAYMENT-REQUIRED until Exact USDC payment ($0.005 / 5000 atomic, no session).",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["jsonrpc", "method"],
                  properties: {
                    jsonrpc: { const: "2.0" },
                    id: {},
                    method: { type: "string" },
                    params: { type: "object" },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: "Free-method JSON-RPC success" },
            402: {
              description:
                "Payment required for tools/call (PAYMENT-REQUIRED header, x402 v2)",
            },
          },
          "x-payment-info": {
            scheme: live.pricing.scheme,
            network: live.pricing.network,
            amount: live.pricing.amountAtomic,
            asset: live.pricing.assetAddress,
            payTo: live.pricing.payTo,
          },
        },
      },
    },
    components: {
      schemas: {
        BtcInsightsTools: {
          type: "object",
          description: `Catalog of ${tools.length} allowlisted tools`,
          properties,
        },
      },
    },
  };
}

function catalogJson(servicesDoc, toolsById) {
  return {
    version: 1,
    site: {
      name: servicesDoc.site.name,
      tagline: servicesDoc.site.tagline,
      brand: servicesDoc.site.brand,
    },
    services: servicesDoc.services.map((svc) => {
      const base = {
        id: svc.id,
        name: svc.name,
        status: svc.status,
        summary: svc.summary,
      };
      if (svc.status !== "live") {
        return { ...base, endpointUrl: null, tools: [], pricing: null };
      }
      return {
        ...base,
        transport: svc.transport,
        endpointUrl: svc.endpointUrl,
        freeMethods: svc.freeMethods,
        paidMethods: svc.paidMethods,
        pricing: svc.pricing,
        tools: (toolsById[svc.id] || []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          example: t.example,
        })),
      };
    }),
  };
}

function mcpServerCard(live, tools) {
  // Pin: informal MCP server-card shape aligned with public x402 discovery IA
  // (clashofcoins server-card). Spec version note in CONTENT_GAPS.md.
  return {
    name: "terrahash-btc-insights",
    description: live.summary,
    version: "1.0.0",
    serverUrl: live.endpointUrl,
    transport: "streamable-http",
    documentationUrl: abs("/skill.md"),
    homepage: abs("/"),
    publisher: {
      name: "Ryno Crypto Mining Services",
      url: "https://rynocrypto.com/",
    },
    auth: {
      publicDiscovery: true,
      publicMethods: live.freeMethods,
      authentication: { type: "x402", oauth: false },
      paymentAuthorization: {
        protocols: ["x402"],
        guidance:
          "Unpaid tools/call returns HTTP 402 with PAYMENT-REQUIRED. Retry with payment header; preserve JSON-RPC body.",
      },
    },
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
    })),
    pricing: {
      amountAtomic: live.pricing.amountAtomic,
      amountUsd: live.pricing.amountUsd,
      network: live.pricing.network,
      payTo: live.pricing.payTo,
      per: "tools/call",
      session: false,
    },
    specPins: {
      mcpServerCardNote:
        "Discovery card modeled on public x402 site IA; not an official MCP registry schema pin.",
      x402Version: 2,
    },
  };
}

function mcpWellKnown(live) {
  return {
    serverUrl: live.endpointUrl,
    transport: "streamable-http",
    serverCard: abs("/.well-known/mcp/server-card.json"),
    documentationUrl: abs("/skill.md"),
  };
}

function agentCard(site, live, tools) {
  // Pin: A2A agent-card fields inspired by protocolVersion 0.2.6 public examples.
  // Autopilot planned service must NOT appear as skills/capabilities.
  return {
    protocolVersion: "0.2.6",
    id: "terrahash-btc-insights",
    name: site.brand,
    description: site.tagline,
    summary: live.summary,
    url: abs("/"),
    preferredTransport: "https",
    provider: {
      organization: site.operator,
      url: "https://rynocrypto.com/",
    },
    version: "1.0.0",
    documentationUrl: abs("/docs"),
    skillsUrl: abs("/skill.md"),
    openApiUrl: abs("/openapi.json"),
    supportedInterfaces: ["mcp", "http"],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    securitySchemes: {
      x402PaymentRequired: {
        type: "apiKey",
        in: "header",
        name: "PAYMENT-SIGNATURE",
        description:
          "After HTTP 402 PAYMENT-REQUIRED, retry with a payment header. Exact header name follows the live challenge.",
      },
    },
    security: [{ x402PaymentRequired: [] }],
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "btc-insights-read",
        name: "BTC Insights read-only tools",
        description:
          "Call allowlisted read-only Bitcoin mining insight tools via paid MCP tools/call after free tools/list.",
        tags: ["bitcoin", "mining", "x402", "read-only"],
        examples: [
          "List BTC Insights tools",
          "Get Braiins spot orderbook after paying Exact USDC",
          "Get Luxor pool hashrate after paying Exact USDC",
        ],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
    ],
    skillToolCount: tools.length,
    specPins: {
      a2aAgentCard: "protocolVersion 0.2.6 (public discovery IA alignment)",
      note: "Planned Autopilot agents intentionally omitted from skills.",
    },
  };
}

function apiCatalog() {
  const item = (path, rel, type, title) => ({
    href: abs(path),
    rel,
    type,
    title,
  });
  return {
    linkset: [
      {
        anchor: abs("/"),
        item: [
          item(
            "/openapi.json",
            ["service-desc"],
            "application/openapi+json",
            "TerraHash x402 OpenAPI",
          ),
          item(
            "/.well-known/mcp/server-card.json",
            ["service"],
            "application/json",
            "MCP server card",
          ),
          item(
            "/.well-known/mcp",
            ["service"],
            "application/json",
            "MCP discovery",
          ),
          item(
            "/.well-known/agent-card.json",
            ["service"],
            "application/json",
            "A2A agent card",
          ),
          item("/llms.txt", ["describedby"], "text/plain", "llms.txt"),
          item(
            "/llms-full.txt",
            ["describedby"],
            "text/plain",
            "llms-full.txt",
          ),
          item("/index.md", ["describedby"], "text/markdown", "index.md"),
          item("/skill.md", ["describedby"], "text/markdown", "Agent skill"),
          item("/agents.md", ["describedby"], "text/markdown", "Agents guide"),
          item("/pricing.md", ["describedby"], "text/markdown", "Pricing"),
          item(
            "/services.json",
            ["collection"],
            "application/json",
            "Services registry",
          ),
          item(
            "/catalog.json",
            ["collection"],
            "application/json",
            "Service catalog",
          ),
          item(
            "/.well-known/x402",
            ["service"],
            "application/json",
            "x402 well-known",
          ),
          item("/robots.txt", ["describedby"], "text/plain", "Robots"),
          item("/sitemap.xml", ["describedby"], "application/xml", "Sitemap"),
        ],
      },
    ],
  };
}

function skillsIndex(live) {
  return {
    version: 1,
    service: {
      name: live.name,
      description: live.summary,
      url: live.endpointUrl,
    },
    format: "agent-skills-v1",
    recommendedEntrypoint: {
      path: "/skills/terrahash-btc-insights/SKILL.md",
      url: abs("/skills/terrahash-btc-insights/SKILL.md"),
      aliases: ["/skills/SKILL.md", "/skill.md"],
      aliasUrls: [abs("/skills/SKILL.md"), abs("/skill.md")],
    },
    whenToUse:
      "Use for read-only Bitcoin mining insights via TerraHash x402 paid MCP.",
    whenNotToUse:
      "Do not use for miner control, trading, withdrawals, or Autopilot agents (planned).",
    authModel: {
      mode: "x402",
      oauth: false,
      publicMethods: live.freeMethods,
      paymentProtocols: ["x402"],
    },
    pricingHints: {
      pricing: "/pricing.md",
      finalPriceAuthority: "402_payment_challenge",
    },
    liveSkills: [
      {
        id: "terrahash-btc-insights",
        path: "/skills/terrahash-btc-insights/SKILL.md",
        status: "live",
      },
    ],
  };
}

function robotsTxt() {
  return `# Agents and scrapers are welcome on this discovery Worker.
User-agent: *
Allow: /

User-agent: GPTBot
Allow: /

User-agent: ChatGPT-User
Allow: /

User-agent: ClaudeBot
Allow: /

User-agent: anthropic-ai
Allow: /

User-agent: Google-Extended
Allow: /

User-agent: Bytespider
Allow: /

User-agent: CCBot
Allow: /

Sitemap: ${abs("/sitemap.xml")}
`;
}

function sitemapXml(paths) {
  const urls = paths
    .filter(
      (p) =>
        p !== "/favicon.ico" &&
        p !== "/favicon.svg" &&
        (!p.includes(".well-known") ||
          p.endsWith(".json") ||
          p.endsWith("mcp") ||
          p.endsWith("api-catalog")),
    )
    .map((p) => `  <url><loc>${abs(p)}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="TerraHash">
  <rect width="32" height="32" rx="6" fill="#0f1412"/>
  <rect x="6" y="6" width="20" height="20" rx="3" fill="#c4a35a"/>
  <rect x="11" y="11" width="10" height="10" rx="1.5" fill="#0f1412"/>
</svg>
`;

function faviconIcoBase64() {
  const size = 32;
  const xorStride = size * 4;
  const andStride = Math.ceil(size / 32) * 4;
  const xorSize = xorStride * size;
  const andSize = andStride * size;
  const dibSize = 40 + xorSize + andSize;
  const buf = Buffer.alloc(6 + 16 + dibSize);
  buf.writeUInt16LE(0, 0);
  buf.writeUInt16LE(1, 2);
  buf.writeUInt16LE(1, 4);
  buf.writeUInt8(size, 6);
  buf.writeUInt8(size, 7);
  buf.writeUInt8(0, 8);
  buf.writeUInt8(0, 9);
  buf.writeUInt16LE(1, 10);
  buf.writeUInt16LE(32, 12);
  buf.writeUInt32LE(dibSize, 14);
  buf.writeUInt32LE(22, 18);
  buf.writeUInt32LE(40, 22);
  buf.writeInt32LE(size, 26);
  buf.writeInt32LE(size * 2, 30);
  buf.writeUInt16LE(1, 34);
  buf.writeUInt16LE(32, 36);
  buf.writeUInt32LE(0, 38);
  buf.writeUInt32LE(xorSize, 42);
  const pixel = (x, y) => {
    const inset = x >= 6 && x < 26 && y >= 6 && y < 26;
    const core = x >= 11 && x < 21 && y >= 11 && y < 21;
    if (core) return [0x0f, 0x14, 0x12, 0xff];
    if (inset) return [0xc4, 0xa3, 0x5a, 0xff];
    return [0x0f, 0x14, 0x12, 0xff];
  };
  let offset = 62;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      buf[offset++] = b;
      buf[offset++] = g;
      buf[offset++] = r;
      buf[offset++] = a;
    }
  }
  return buf.toString("base64");
}

function addRoute(routes, path, body, contentType, extra = {}) {
  if (routes[path]) throw new Error(`duplicate route ${path}`);
  const payload =
    typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n";
  routes[path] = {
    contentType,
    body: payload,
    etag:
      '"' +
      createHash("sha256").update(payload).digest("hex").slice(0, 16) +
      '"',
    ...extra,
  };
}

async function main() {
  const servicesDoc = await loadJson(join(root, "content/services.json"));
  assertServices(servicesDoc);
  const live = servicesDoc.services.find((s) => s.id === "btc-insights");
  if (!live || live.status !== "live")
    throw new Error("btc-insights live service required");
  if (!live.endpointUrl) {
    throw new Error("btc-insights.endpointUrl is required");
  }
  EXTERNAL_ALLOWED.add(live.endpointUrl);
  const tools = loadTools(live);
  if (tools.length !== DECISION_6_PAID_ALLOWED.length) {
    throw new Error(
      `expected ${DECISION_6_PAID_ALLOWED.length} Decision 6 tools, got ${tools.length}`,
    );
  }
  assertLiveOfferAligned(live, tools);
  // Persist pricing alignment so checked-in services.json cannot drift.
  await writeFile(
    join(root, "content/services.json"),
    JSON.stringify(servicesDoc, null, 2) + "\n",
    "utf8",
  );

  // Keep content + vendor name snapshots aligned with the live offer SoT.
  const contentCatalog = {
    source:
      "Generated from scripts/lib/x402-live-offer.mjs (gateway paid-routes Decision 6 + btc-insights-tools.json schemas)",
    verifiedAgainst: {
      productionToolsListCount: tools.length,
      paidRoutesAllowlist: "apps/x402-gateway/config/paid-routes.json",
      gatewayPricingSnapshot:
        "apps/x402-gateway/config/btc-insights-tools.json",
      liveOffer: "scripts/lib/x402-live-offer.mjs",
    },
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      required: t.required,
      inputSchema: t.inputSchema,
      example: t.example,
    })),
  };
  await writeFile(
    join(root, "content/tools/btc-insights-tools.json"),
    JSON.stringify(contentCatalog, null, 2) + "\n",
    "utf8",
  );
  await writeFile(
    join(root, "vendor/btc-insights-tool-names.json"),
    JSON.stringify({ tools: tools.map((t) => t.name) }, null, 2) + "\n",
    "utf8",
  );
  const toolsById = { [live.id]: tools };

  const routes = {};
  addRoute(routes, "/site.css", SITE_CSS, "text/css; charset=utf-8");
  addRoute(routes, "/favicon.svg", FAVICON_SVG, "image/svg+xml; charset=utf-8");
  addRoute(routes, "/favicon.ico", faviconIcoBase64(), "image/x-icon", {
    encoding: "base64",
  });
  addRoute(
    routes,
    "/gtm-bootstrap.js",
    GTM_BOOTSTRAP_JS,
    "application/javascript; charset=utf-8",
  );
  addRoute(
    routes,
    "/",
    buildHome(servicesDoc.site, servicesDoc.services, live, tools),
    "text/html; charset=utf-8",
  );
  addRoute(
    routes,
    "/pricing",
    buildPricingHtml(servicesDoc.site, live),
    "text/html; charset=utf-8",
  );
  addRoute(
    routes,
    "/about",
    buildSimplePage(servicesDoc.site, {
      title: "About",
      heading: "About",
      canonicalPath: "/about",
      paragraphs: [
        `${esc(servicesDoc.site.brand)} discovery for x402-consumable TerraHash services, operated by ${esc(servicesDoc.site.operator)}.`,
        "This Worker serves documentation and machine-readable discovery only. It does not verify payments, hold keys, or proxy the paid gateway.",
        'TerraHash Autopilot Agents are <span class="badge planned">coming soon</span>.',
      ],
    }),
    "text/html; charset=utf-8",
  );
  addRoute(
    routes,
    "/contact",
    buildSimplePage(servicesDoc.site, {
      title: "Contact",
      heading: "Contact",
      canonicalPath: "/contact",
      paragraphs: [
        `Email: <a href="mailto:${esc(servicesDoc.site.contactEmail)}">${esc(servicesDoc.site.contactEmail)}</a>`,
        'Bug reports and service issues: <a href="https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/issues" rel="noopener noreferrer">GitHub Issues</a>. Questions: <a href="https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/discussions" rel="noopener noreferrer">GitHub Discussions</a>.',
        "This discovery site has no support ticket API and never settles payments.",
      ],
    }),
    "text/html; charset=utf-8",
  );
  addRoute(
    routes,
    "/privacy",
    buildSimplePage(servicesDoc.site, {
      title: "Privacy",
      heading: "Privacy",
      canonicalPath: "/privacy",
      paragraphs: [
        "This discovery Worker serves static content. It does not intentionally collect account credentials, payment payloads, or request bodies. Cloudflare platform logs may still apply at the zone; this package does not enable Worker invocation logging.",
        "Do not send secrets to discovery routes. Payment happens only against the existing gateway endpoint.",
        "TODO: link a formal privacy policy URL when the operator publishes one (see CONTENT_GAPS.md).",
      ],
    }),
    "text/html; charset=utf-8",
  );
  addRoute(
    routes,
    "/docs",
    buildDocsHtml(servicesDoc.site, live),
    "text/html; charset=utf-8",
  );

  const skill = skillMarkdown(servicesDoc.site, live, tools);
  addRoute(routes, "/skill.md", skill, "text/markdown; charset=utf-8");
  addRoute(
    routes,
    "/skills/terrahash-btc-insights/SKILL.md",
    skill,
    "text/markdown; charset=utf-8",
  );
  addRoute(routes, "/skills/SKILL.md", skill, "text/markdown; charset=utf-8");
  addRoute(
    routes,
    "/skills/index.json",
    skillsIndex(live),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/.well-known/skills/index.json",
    skillsIndex(live),
    "application/json; charset=utf-8",
  );

  addRoute(
    routes,
    "/.well-known/mcp",
    mcpWellKnown(live),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/.well-known/mcp/server-card.json",
    mcpServerCard(live, tools),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/.well-known/agent-card.json",
    agentCard(servicesDoc.site, live, tools),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/.well-known/api-catalog",
    apiCatalog(),
    'application/linkset+json; profile="https://www.rfc-editor.org/rfc/rfc9727"; charset=utf-8',
  );

  addRoute(
    routes,
    "/agents.md",
    agentsMarkdown(servicesDoc.site, live, tools),
    "text/markdown; charset=utf-8",
  );
  addRoute(
    routes,
    "/index.md",
    indexMarkdown(servicesDoc.site, live, tools),
    "text/markdown; charset=utf-8",
  );
  addRoute(
    routes,
    "/llms.txt",
    llmsTxt(servicesDoc.site, live, tools),
    "text/plain; charset=utf-8",
  );
  addRoute(
    routes,
    "/llms-full.txt",
    llmsFullTxt(servicesDoc.site, live, tools),
    "text/plain; charset=utf-8",
  );
  addRoute(
    routes,
    "/openapi.json",
    openApi(live, tools),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/services.json",
    servicesDoc,
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/catalog.json",
    catalogJson(servicesDoc, toolsById),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/.well-known/x402",
    wellKnownX402(live, tools),
    "application/json; charset=utf-8",
  );
  addRoute(
    routes,
    "/pricing.md",
    pricingMarkdown(live),
    "text/markdown; charset=utf-8",
  );
  addRoute(routes, "/robots.txt", robotsTxt(), "text/plain; charset=utf-8");

  const pathList = Object.keys(routes).sort();
  addRoute(
    routes,
    "/sitemap.xml",
    sitemapXml(pathList.concat(["/sitemap.xml"])),
    "application/xml; charset=utf-8",
  );

  // Forbidden payment routes must not exist
  for (const bad of [
    "/buy",
    "/quote",
    "/status",
    "/v1/paid",
    "/v1/paid/mcp/btc-insights",
  ]) {
    if (routes[bad]) throw new Error(`payment/proxy route leaked: ${bad}`);
  }

  await rm(generatedDir, { recursive: true, force: true });
  await mkdir(generatedDir, { recursive: true });

  const routeModule = `/* AUTO-GENERATED by scripts/build.mjs — do not edit */
export const ROUTES = ${JSON.stringify(routes, null, 2)};
export const ROUTE_PATHS = ${JSON.stringify(Object.keys(routes).sort(), null, 2)};
export const EXTERNAL_ALLOWED = ${JSON.stringify([...EXTERNAL_ALLOWED], null, 2)};
export const SITE_ORIGIN = ${JSON.stringify(SITE_ORIGIN)};
export const BUILD_META = ${JSON.stringify(
    {
      toolCount: tools.length,
      liveEndpoint: live.endpointUrl,
      payTo: live.pricing.payTo,
      siteOrigin: SITE_ORIGIN,
      // Deterministic fingerprint of registry + tools (no wall-clock churn).
      contentFingerprint: createHash("sha256")
        .update(
          JSON.stringify({
            site: servicesDoc.site,
            services: servicesDoc.services,
            tools,
          }),
        )
        .digest("hex")
        .slice(0, 16),
    },
    null,
    2,
  )};
`;
  const routesPath = join(generatedDir, "routes.mjs");
  const manifestPath = join(generatedDir, "route-manifest.json");
  await writeFile(routesPath, routeModule);
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        siteOrigin: SITE_ORIGIN,
        paths: Object.keys(routes).sort(),
        contentTypes: Object.fromEntries(
          Object.entries(routes).map(([p, r]) => [p, r.contentType]),
        ),
        toolNames: tools.map((t) => t.name),
        externalAllowed: [...EXTERNAL_ALLOWED],
      },
      null,
      2,
    ) + "\n",
  );

  // Keep generated + rewritten content artifacts prettier-clean so
  // `npm run format:check` stays green after discovery build.
  const prettier = spawnSync(
    process.execPath,
    [
      resolve(root, "../../node_modules/prettier/bin/prettier.cjs"),
      "--write",
      routesPath,
      manifestPath,
      join(root, "content/services.json"),
      join(root, "content/tools/btc-insights-tools.json"),
    ],
    { stdio: "inherit" },
  );
  if (prettier.status !== 0) {
    throw new Error("prettier failed on generated discovery routes");
  }

  console.log(
    `built ${Object.keys(routes).length} routes; tools=${tools.length}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
