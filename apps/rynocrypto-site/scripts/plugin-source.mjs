import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SOURCE_SHA = "6adff2eb09bef6488f9024385382970a664aab35";
export const VERIFIED_DATE = "2026-12-13";
export const PROMPT_HASH =
  "e75513a9d0dc385711d43f258cf8ca2eee801ca35b352d4a7eeb58ef8ddb0c06";
export const PROMPT_BYTES = 643;
export const SOURCE_HASHES = Object.freeze({
  "README.md":
    "cf56bcb1be138d621aef122b7fcf0c4cf7ba1b785e31db0a3756e309b8be57d1",
  "docs/chatgpt.md":
    "46ca8d059f6f7cb8f8603f70144f7ae777e7532479f09d1db1383c182e9e872b",
  "docs/endpoints.md":
    "5aa8ca3bed60b4c1765d0c433b0436552eb7c67100b9585f280044de3a42a959",
  "docs/grok.md":
    "60460d8782b9628274e568605acf376140d1a1a74a2f8915e7ce74944adf4aac",
  "docs/hermes.md":
    "f9c7727b115378838118541249117d275659f12361e3d3e937728c5fcadc3f49",
  "docs/hosts.md":
    "28f6b2e7f6d70fc6d310dbc86eaf27a1d4b0c7f418169415f9715ed808801d08",
  "docs/openclaw.md":
    "fd6ed485b0e42c3a94dfaaabefb385f083d08a97fe857a1a9da9efda4f34645c",
  "docs/production-endpoints.md":
    "2a3f175247d4f426f8608da6a2e916d94d530ced7425a877dbf54fc4eced959d",
  "docs/protocol-pins.md":
    "ea35128105139d7cc796ac1b84d17d28a977e49b264bd31b269214cb10773a52",
  "docs/security-and-provenance.md":
    "6fdd3a5a60280287a4a8dfb87047f3a4811f47b45743a65de858a801cbcc8103",
  "docs/x402-wallet.md":
    "bfe5fcb25214012b486850b853229db8134e816752ff1f137a151f483690f866",
  "plugins/terrahash-autopilot/pyproject.toml":
    "2aec746232a22f0309be838da0dbde431e351ce0d137a1f4dc8ce27886e24ea9",
});
export const SNAPSHOT_URL = new URL("../content/plugin/", import.meta.url);
const INSTALL_URL = new URL("../content/install-body.html", import.meta.url);
export const hash = (value) => createHash("sha256").update(value).digest("hex");

// Pure extraction: no trimming, newline replacement, file access, or decoding tricks.
export function extractAgentPrompt(readme) {
  if (typeof readme !== "string") throw new TypeError("README must be text");
  const headings = [...readme.matchAll(/^## Agent prompt\r?$/gm)];
  if (headings.length !== 1)
    throw new Error("Expected exactly one ## Agent prompt heading");
  const start = headings[0].index + headings[0][0].length;
  const tail = readme.slice(start);
  const nextHeading = tail.search(/^#{1,2} /m);
  const section = nextHeading < 0 ? tail : tail.slice(0, nextHeading);
  const blocks = [
    ...section.matchAll(/^```text\r?\n([\s\S]*?)^```[ \t]*\r?$/gm),
  ];
  if (blocks.length !== 1)
    throw new Error(
      "Expected exactly one fenced text block under ## Agent prompt",
    );
  return blocks[0][1];
}

export function readPluginFiles(snapshotUrl = SNAPSHOT_URL) {
  const manifest = JSON.parse(
    readFileSync(new URL("source-manifest.json", snapshotUrl), "utf8"),
  );
  if (
    manifest.sha !== SOURCE_SHA ||
    manifest.verifiedDate !== VERIFIED_DATE ||
    manifest.promptHash !== PROMPT_HASH ||
    JSON.stringify(Object.entries(manifest.files).sort()) !==
      JSON.stringify(Object.entries(SOURCE_HASHES).sort())
  ) {
    throw new Error("Plugin source manifest does not match pinned source");
  }
  const files = {};
  for (const [path, digest] of Object.entries(SOURCE_HASHES)) {
    const bytes = readFileSync(new URL(path, snapshotUrl));
    if (hash(bytes) !== digest)
      throw new Error(`Plugin source hash mismatch: ${path}`);
    files[path] = bytes.toString("utf8");
  }
  return files;
}

export function loadPluginSource(snapshotUrl = SNAPSHOT_URL) {
  const files = readPluginFiles(snapshotUrl);
  const prompt = extractAgentPrompt(files["README.md"]);
  if (
    hash(prompt) !== PROMPT_HASH ||
    Buffer.byteLength(prompt) !== PROMPT_BYTES
  ) {
    throw new Error("Agent prompt hash or byte length mismatch");
  }
  return {
    sha: SOURCE_SHA,
    shortSha: SOURCE_SHA.slice(0, 7),
    prompt,
    promptHash: PROMPT_HASH,
    verifiedDate: VERIFIED_DATE,
  };
}
export function loadInstallBody() {
  loadPluginSource(); // Never let a stale fragment bypass source verification.
  const body = readFileSync(INSTALL_URL, "utf8");
  if (body !== renderInstallBody())
    throw new Error(
      "Installation fragment is stale; regenerate with --write-install",
    );
  return body;
}

// Explicit maintenance operation only. Normal builds read the portable snapshot.
export function snapshotFromGit(repoPath) {
  for (const [path, digest] of Object.entries(SOURCE_HASHES)) {
    const bytes = execFileSync("git", [
      "-C",
      repoPath,
      "show",
      `${SOURCE_SHA}:${path}`,
    ]);
    if (hash(bytes) !== digest)
      throw new Error(`Git source hash mismatch: ${path}`);
    const target = new URL(path, SNAPSHOT_URL);
    mkdirSync(new URL("./", target), { recursive: true });
    writeFileSync(target, bytes);
  }
  writeFileSync(
    new URL("source-manifest.json", SNAPSHOT_URL),
    JSON.stringify(
      {
        repository:
          "https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin",
        sha: SOURCE_SHA,
        verifiedDate: VERIFIED_DATE,
        promptHash: PROMPT_HASH,
        files: SOURCE_HASHES,
      },
      null,
      2,
    ) + "\n",
  );
}

const escape = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const base = `https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/blob/${SOURCE_SHA}/`;
const cite = (file, label = file) =>
  `<a href="${base}${file}">${escape(label)}</a>`;
const code = (id, text, label = "Copy command") =>
  `<pre><code id="${id}">${escape(text)}</code></pre>\n<button type="button" data-copy="${id}">${label}</button>`;
// Host placeholder config. The agent prompt no longer contains an mcpServers
// object, so the docs page must not read that JSON out of the prompt fence.
export const PLACEHOLDER_MCP_CONFIG = `{
  "mcpServers": {
    "autopilot": { "url": "\${AUTOPILOT_MCP_URL}" },
    "btc-insights": { "url": "\${BTC_INSIGHTS_MCP_URL}" }
  }
}
`;
export function renderMcpConfigBlock(snippet) {
  if (typeof snippet !== "string" || !snippet.includes('"mcpServers"')) {
    return `<p>Leave generated <code>servers.json</code> as URL placeholders only. Do not add headers.</p>`;
  }
  return `<p>Leave <code>servers.json</code> in this shape. Do not add headers. This example is separate from the agent prompt.</p>
${code("install-placeholder-config", snippet, "Copy configuration")}`;
}
const block = (text, language) => {
  const match = text.match(
    new RegExp("^```" + language + "\\r?\\n([\\s\\S]*?)^```", "m"),
  );
  if (!match) throw new Error(`Missing ${language} source block`);
  return match[1];
};

export function renderInstallBody() {
  const source = loadPluginSource();
  const files = readPluginFiles();
  const readme = files["README.md"];
  const section = (id, title, file, body) =>
    `<section aria-labelledby="${id}">\n<h2 id="${id}">${title}</h2>\n<p class="source-link">Source: ${cite(file)}</p>\n${body}\n</section>`;
  const toc = [
    ["install-client", "Install the client and agent prompt"],
    ["cursor-install", "Install in Cursor"],
    ["configure-plugin", "Configure and check services"],
    ["wallet-check", "Check wallet presence"],
    ["services-skills", "Services, skills and tool allowlists"],
    ["endpoints-prices", "Endpoints and prices"],
    ["host-support", "Host support"],
    ["security-provenance", "Security and provenance"],
    ["protocol-pins", "Protocol pins"],
    ["validate-locally", "Validate locally"],
    ["troubleshooting", "Troubleshooting"],
  ];
  const services = [
    ["Autopilot MCP", "Connect the host", "connect-autopilot-mcp"],
    [
      "Autopilot MCP",
      "estimate_mining_profitability",
      "estimate-mining-profitability",
    ],
    [
      "Autopilot MCP",
      "network_market_brief",
      "No skill. The client allowlists this read-only tool.",
    ],
    ["BTC Insights MCP", "Connect the host", "connect-btc-insights-mcp"],
    [
      "BTC Insights MCP",
      "get_current_hashprice, get_hashprice",
      "btc-hashprice-read",
    ],
    ["BTC Insights MCP", "get_network_overview", "btc-network-overview"],
    ["Autopilot A2A 0.3.0", "message/send, tasks/get", "connect-autopilot-a2a"],
  ];
  const table = (caption, headings, rows) =>
    `<table><caption>${caption}</caption><thead><tr>${headings.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const hostRows = [
    [
      "Cursor",
      "Primary",
      "Store index <code>.cursor-plugin/marketplace.json</code> → <code>plugins/terrahash-autopilot/</code> (manifest, skills/, rules/, mcp.json, autopilot-plugin)",
    ],
    [
      "Claude Desktop / claude.ai",
      "First-class docs",
      "Remote Custom Connector (HTTPS Streamable HTTP); local stdio via pinned <code>mcp-remote@0.17.4</code>",
    ],
    [
      "Claude Code",
      "Secondary",
      "Clone or copy <code>plugins/terrahash-autopilot/skills/</code>; follow <code>AGENTS.md</code> / <code>CLAUDE.md</code>. No root Agent Plugins <code>plugin.json</code>",
    ],
    [
      "ChatGPT",
      "Docs-only research; docs-only notes",
      `Manual Custom MCP URL possible; no Agent Plugins / Actions package shipped. ${cite("docs/chatgpt.md", "ChatGPT notes")}`,
    ],
    [
      "Hermes",
      "Docs + example config; docs-only notes",
      `MCP client against the registry URL; this plugin does not pay. ${cite("docs/hermes.md", "Hermes notes")}`,
    ],
    [
      "OpenClaw",
      "Docs-only stub; docs-only notes",
      `<code>mcp.servers</code> Streamable HTTP to the registry. ${cite("docs/openclaw.md", "OpenClaw notes")}`,
    ],
    [
      "Grok / xAI",
      "Docs-only stub; docs-only notes",
      `Custom MCP connector URL. ${cite("docs/grok.md", "Grok notes")}`,
    ],
  ];
  return `<p class="source-provenance">Plugin source <code>${source.shortSha}</code>. Source reviewed <time datetime="${source.verifiedDate}">${source.verifiedDate} UTC</time>. These are instructions, not a report that installation or network checks were run.</p>
<nav aria-label="Installation contents"><ol>${toc.map(([id, title]) => `<li><a href="#${id}">${title}</a></li>`).join("")}</ol></nav>
${section(
  "install-client",
  "Install the client and agent prompt",
  "README.md",
  `<p>Autopilot is a planning and operations platform. This host connector ships Cursor skills, URL placeholders and the read-only <code>autopilot-plugin</code> client for Autopilot and BTC Insights.</p>
<p>Use Python 3.12 or newer. The README requirement is confirmed by <code>requires-python = ">=3.12"</code> in ${cite("plugins/terrahash-autopilot/pyproject.toml", "package metadata")}.</p>
${code("install-pip", block(readme.slice(readme.indexOf("## Install")), "sh"))}
<p>The command above is copied verbatim from the pinned README. Its Git install URL follows the repository default branch; the documentation snapshot on this page is pinned, not the package fetched by that command.</p>
<h3 id="agent-prompt">Agent prompt</h3>
<p>Copy the complete source prompt into the host agent. Text stays selectable if copying is unavailable. SHA-256: <code>${source.promptHash}</code>. This prompt is the discovery quickstart. It is not the prompt text from commit <code>${source.sha}</code>.</p>
${code("install-agent-prompt", source.prompt, "Copy prompt")}`,
)}
${section(
  "cursor-install",
  "Install in Cursor",
  "README.md",
  `<p>Import <code>https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin</code> under <strong>Dashboard → Plugins &amp; MCPs → Team marketplaces → Import from a repository</strong>, then install <strong>terrahash-autopilot</strong>.</p>
<p>Without a team marketplace, copy <code>plugins/terrahash-autopilot</code> to <code>~/.cursor/plugins/local/terrahash-autopilot</code> and reload Cursor. The repo-local store index is not proof of a cursor.com/marketplace submission. See ${cite("docs/hosts.md")}.</p>
<p>Skill files live in <code>plugins/terrahash-autopilot/skills/&lt;name&gt;/SKILL.md</code>.</p>`,
)}
${section(
  "configure-plugin",
  "Configure and check services",
  "README.md",
  `<p>Set <code>AUTOPILOT_MCP_URL</code> and <code>BTC_INSIGHTS_MCP_URL</code> in the operator environment or under <strong>Plugins → Configure</strong>. Generated config keeps those names as placeholders. Do not print environment variables or write secret values.</p>
${code("install-init", "autopilot-plugin init\nautopilot-plugin init --mcp-json servers.json\n")}
${renderMcpConfigBlock(PLACEHOLDER_MCP_CONFIG)}
<blockquote><p>The operator environment must already contain AUTOPILOT_MCP_URL and
BTC_INSIGHTS_MCP_URL. If either name is unset, stop and ask the operator to
set it. Autopilot's URL must be loopback (127.0.0.1, ::1, or localhost).
Do not invent a public hostname.</p></blockquote>
<p>The README loopback requirement governs this client. Broader private-network diagnostic examples in ${cite("docs/endpoints.md")} and ${cite("docs/hosts.md")} are not presented as supported client configuration.</p>
${code("install-doctor", "autopilot-plugin doctor\nautopilot-plugin list-services\n")}`,
)}
${section(
  "wallet-check",
  "Check wallet presence",
  "docs/x402-wallet.md",
  `<p>This is a presence check, not payment setup for this client. Add a separate <code>wallet-mcp</code> entry to the operator's <code>~/.cursor/mcp.json</code> or project <code>.cursor/mcp.json</code>. Do not commit it or put it in <code>servers.json</code>, <code>autopilot-plugin.yaml</code> or the repository's <code>mcp.json</code>. No headers or credential fields.</p>
${code("install-wallet-config", block(files["docs/x402-wallet.md"], "json"), "Copy configuration")}
<p>Restart Cursor and confirm <code>wallet-mcp</code> is connected under Settings → MCP. The first wallet tool opens a browser for the person to allow the connection. Decline Coinbase's offer of an agent wallet so the session stays in <strong>approval mode</strong>. Do not create a local private key, fund a wallet or use headless agent-wallet mode.</p>
<p>Call <strong>only <code>get_wallets</code></strong> for this check. It passes only if at least one wallet the person controls is returned. Report present or absent. If the tool is missing or returns no wallet, report that the wallet check failed and stop. Do not print keys, seed phrases, tokens or session material.</p>
<p>Do not call <code>initiate_x402_request</code>, <code>complete_x402_request</code>, <code>send</code>, <code>swap</code> or <code>send_calls</code>. Do not probe or use other wallet tools to complete a <code>payment_required</code> error. The client does not settle, sign, pay or move funds.</p>
<p>Wallet guidance was checked against Coinbase documentation on <time datetime="2026-12-09">2026-12-09</time>, as recorded in the source. Follow Coinbase for Wallet MCP installation details and this plugin's source for permitted behavior.</p>`,
)}
${section(
  "services-skills",
  "Services, skills and tool allowlists",
  "README.md",
  `${table(
    "Services and skills",
    ["Service", "What the skills call", "Skill"],
    services.map((row) => row.map(escape)),
  )}
<p>The client also allowlists BTC Insights read-only tools without dedicated skills: <code>get_hashprice_volatility</code>, <code>get_network_hashrate</code> (production paid-MCP / grant canary tool), <code>get_network_difficulty</code>, <code>get_network_difficulty_adjustment</code>, <code>get_asic_models</code>, <code>get_asic_energy_calc</code>, <code>calculate_mining_economics</code>, <code>get_coingecko_btc_price</code>.</p>
<p>BTC Insights is not an A2A agent. Autopilot A2A uses its separate adapter and <code>connect-autopilot-a2a</code> skill. The protocol mirror's older validator evidence is not the complete current client allowlist. ${cite("docs/protocol-pins.md")} and ${cite("docs/production-endpoints.md")} describe that distinction; upstream <code>catalog.yaml</code> wins on catalog conflicts.</p>`,
)}
${section(
  "endpoints-prices",
  "Endpoints and prices",
  "docs/production-endpoints.md",
  `<p>Published source facts reviewed <time datetime="${VERIFIED_DATE}">${VERIFIED_DATE} UTC</time>; this site build did not probe services or re-verify prices over the network. The source marks these production endpoints as verified.</p>
${table(
  "Published BTC Insights endpoints",
  ["Surface", "URL"],
  [
    [
      "Canonical public registry",
      "<code>https://mcp-gateway.rynocrypto.com</code>",
    ],
    [
      "Free / OBO BTC Insights MCP",
      "<code>https://mcp-gateway.rynocrypto.com/registry/btc-insights/</code>",
    ],
    [
      "Keycloak issuer",
      "<code>https://mcp-gateway.rynocrypto.com/realms/mcp-gateway</code>",
    ],
    [
      "Paid MCP via x402",
      "<code>POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights</code>",
    ],
  ],
)}
<p>Set <code>BTC_INSIGHTS_MCP_URL</code> to the registry URL for customer-facing Claude, Cursor or generic MCP clients. Customers never Tailscale. Operator local examples are <code>http://127.0.0.1:18100/mcp</code> for Autopilot MCP, <code>http://127.0.0.1:18101/</code> for Autopilot A2A (not via <code>mcp.json</code>), and <code>http://127.0.0.1:18000/mcp</code> for BTC Insights. ${cite("docs/endpoints.md")}</p>
<p>No public Autopilot MCP or A2A connector URL is asserted here. Keep <code>AUTOPILOT_MCP_URL</code> operator-supplied and loopback for this client.</p>
${table(
  "Published prices, as recorded in the pinned source",
  ["Service", "Price"],
  [
    ["Autopilot MCP estimate_mining_profitability", "Not published"],
    ["Autopilot MCP network_market_brief", "Not published"],
    ["Autopilot A2A message/send and tasks/get", "Not published"],
    ["Free registry BTC Insights MCP", "No x402 charge on the registry path"],
    [
      "Paid MCP POST /v1/paid/mcp/btc-insights",
      "Exact 10000 atomic USDC ($0.01) on eip155:8453 (Base mainnet), payTo ending CaC4",
    ],
  ],
)}
<p>Product HTTP challenges use a different Exact amount: <code>10000</code> atomic USDC (<code>$0.01</code>), for example <code>GET /v1/paid/insights/network-overview</code>. They are a separate path, not the paid MCP definition. The plugin detects HTTP 402 / <code>payment_required</code> and stops without payment.</p>
<p>Paid MCP source verification used a real allowlisted <code>tools/call</code> with <code>params.name</code>, including <code>get_network_hashrate</code>. A bare <code>{&quot;method&quot;:&quot;tools/call&quot;}</code> is invalid. This is source context, not an instruction for this client to pay or run a canary.</p>`,
)}
${section(
  "host-support",
  "Host support",
  "docs/hosts.md",
  `${table("Original host support descriptions, with docs-only qualifiers", ["Host", "Support level", "Mechanism"], hostRows)}
<h3 id="claude-custom-connector">Claude Desktop / claude.ai Custom Connector</h3>
<p>Open <strong>Customize → Connectors</strong> (Pro/Max) or org <strong>Connectors</strong> (Team/Enterprise). Choose <strong>Add custom connector</strong> and paste <code>https://mcp-gateway.rynocrypto.com/registry/btc-insights/</code>. Confirm the detected sign-in method against Keycloak-in-registry expectations; enable per conversation through <strong>+ → Connectors</strong>.</p>
<p>Remote Custom Connectors reach public HTTPS port 443 from Anthropic infrastructure, not loopback or Tailscale. <code>claude_desktop_config.json</code> is stdio-only and requires <code>command</code>; do not put a remote <code>url</code> entry there.</p>
<h3 id="claude-local-bridge">Claude local stdio bridge</h3>
<p>For operator development against local HTTP MCP, use this source example. Keep the reviewed pin <code>mcp-remote@0.17.4</code>; do not replace it with an unpinned version or <code>@latest</code>.</p>
${code("install-claude-bridge", block(files["docs/hosts.md"], "json"), "Copy configuration")}
<p>Hermes uses profile <code>config.yaml</code> → <code>mcp_servers</code>; start a new session or use <code>/reload-mcp</code> after configuration. Native Hermes MCP does not pay HTTP 402. ChatGPT manual Custom MCP, Grok custom connectors and OpenClaw <code>mcp.servers</code> remain docs-only notes, not shipped host packages or tested store installations.</p>`,
)}
${section(
  "security-provenance",
  "Security and provenance",
  "docs/security-and-provenance.md",
  `<p>Skills are untrusted guidance. They do not grant permissions, issue approvals or bypass upstream policy. Never accept a caller-supplied approval boolean as authorization. Autopilot authorization and BTC Insights <code>execution.py</code> / <code>security/</code> remain authoritative.</p>
<p>Preserve demo/fixture versus live provenance on tool results. Profitability results may be fixture-backed; BTC Insights may use demo datasets or approved live sources. Never relabel demo data as live market truth.</p>
<p>Keep secrets out of git, prompts, generated config and logs. Plugin variables declare names only; values belong in the host dashboard or operator environment. Bearer values must not appear in logs or errors. Upstream CI uses <code>detect-secrets</code> and <code>.secrets.baseline</code>.</p>
<p>Connector guidance and upstream policy deny miner/pool control, trading, withdrawals, payment routes, <code>publish_agent_card</code> and arbitrary shell as a product tool. These are connector boundaries, not a description of the broader platform. Do not publish unpaid origin bypasses, full seller addresses or invented public hostnames.</p>`,
)}
${section(
  "protocol-pins",
  "Protocol pins",
  "docs/protocol-pins.md",
  `<p>The client speaks MCP <code>2025-06-18</code> only. If a server answers with another revision, stop. Autopilot A2A is pinned to <code>0.3.0</code>. BTC Insights A2A is design-only upstream.</p>
<p>The mirror cites Autopilot evidence SHA <code>5d5fb3e952bbe2df50ea2453f9bb309f17796d72</code>, path <code>protocol-lock/pins.yaml</code>, and BTC Insights evidence SHA <code>b24e0a2704f697d7194785c14b3a5aa353228f7d</code>. Autopilot <code>protocol-lock/pins.yaml</code> remains the machine-readable source of truth. Those evidence SHAs are distinct from this page's plugin snapshot SHA.</p>
<p>The publication gate is <code>publishable: false</code>. Verified BTC Insights production endpoints do not imply an Autopilot registry publication or a marketplace listing. Advance protocol mirrors and validators together deliberately.</p>`,
)}
${section(
  "validate-locally",
  "Validate locally",
  "README.md",
  `<p>From a checkout of the plugin repository, run the README commands below. They are reproduced verbatim and were not executed while authoring this page.</p>
${code("install-validate", block(readme.slice(readme.indexOf("## Validate locally")), "bash"))}`,
)}
${section(
  "troubleshooting",
  "Troubleshooting",
  "README.md",
  `<ul>
<li>Missing URL variable: stop and ask the operator to set it. Do not print environment values or invent an endpoint.</li>
<li>Wrong MCP revision: stop rather than negotiate a revision other than <code>2025-06-18</code>.</li>
<li>HTTP 402 or <code>payment_required</code>: stop. Do not retry with a signature or wallet payment. ${cite("docs/x402-wallet.md")}</li>
<li>Missing <code>get_wallets</code> or no wallet returned: report a failed presence check and stop.</li>
<li>Cursor skills not loaded after a local copy: reload Cursor. For Wallet MCP, restart Cursor and check Settings → MCP. ${cite("docs/x402-wallet.md")}</li>
<li>Claude strips <code>mcpServers</code> or rejects a URL entry in desktop config: remote HTTPS belongs in Custom Connectors; local HTTP needs the pinned stdio bridge. ${cite("docs/hosts.md")}</li>
<li>Remote host cannot reach operator loopback or Tailscale: use the documented public BTC Insights registry Custom Connector, not a private diagnostic URL. This is not a public Autopilot endpoint workaround. ${cite("docs/endpoints.md")}</li>
</ul>`,
)}
`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "--snapshot" && process.argv[3]) {
    snapshotFromGit(process.argv[3]);
    console.log(`Verified snapshot ${loadPluginSource().sha}`);
  } else if (process.argv[2] === "--write-install") {
    writeFileSync(INSTALL_URL, renderInstallBody());
    console.log(`Wrote ${fileURLToPath(INSTALL_URL)}`);
  } else {
    console.log(JSON.stringify(loadPluginSource(), null, 2));
  }
}
