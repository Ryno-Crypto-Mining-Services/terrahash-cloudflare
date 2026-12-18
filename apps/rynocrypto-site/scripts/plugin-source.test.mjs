import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import {
  SOURCE_SHA,
  SOURCE_HASHES,
  SNAPSHOT_URL,
  PROMPT_HASH,
  PROMPT_BYTES,
  VERIFIED_DATE,
  PLACEHOLDER_MCP_CONFIG,
  extractAgentPrompt,
  hash,
  loadPluginSource,
  readPluginFiles,
  renderInstallBody,
  renderMcpConfigBlock,
  loadInstallBody,
} from "./plugin-source.mjs";

const files = readPluginFiles();
const source = loadPluginSource();
const html = loadInstallBody();
// Use a real HTML parser for text/entity decoding, not a regex pretending to be DOM text.
// Python is used for offline tests only, never by the build-time source loader.
const parsed = JSON.parse(
  execFileSync(
    "python3",
    [
      "-c",
      `
import sys,json
from html.parser import HTMLParser
class Parser(HTMLParser):
 def __init__(self):
  super().__init__(convert_charrefs=True); self.ids=[]; self.copies=[]; self.links=[]; self.code={}; self.stack=[]; self.text=[]; self.toc=0; self.in_nav=False; self.sections=0; self.headings=[]
 def handle_starttag(self,tag,attrs):
  a=dict(attrs)
  if 'id' in a: self.ids.append(a['id'])
  if tag=='section': self.sections+=1
  if tag=='h2': self.headings.append(a.get('id'))
  if tag=='nav': self.in_nav=True
  if tag=='a':
   self.links.append(a.get('href',''))
   if self.in_nav: self.toc+=1
  if tag=='button': self.copies.append([a.get('type'),a.get('data-copy')])
  if tag=='code' and 'id' in a: self.stack.append(a['id']); self.code[a['id']]=''
 def handle_endtag(self,tag):
  if tag=='code' and self.stack: self.stack.pop()
  if tag=='nav': self.in_nav=False
 def handle_data(self,data):
  if self.stack: self.code[self.stack[-1]]+=data
  else: self.text.append(data)
p=Parser(); p.feed(sys.stdin.read()); print(json.dumps(dict(ids=p.ids,copies=p.copies,links=p.links,code=p.code,text=''.join(p.text),toc=p.toc,sections=p.sections,headings=p.headings)))
`,
    ],
    { input: html, encoding: "utf8" },
  ),
);

function withSnapshot(fn) {
  const dir = mkdtempSync(
    join(process.env.TMPDIR || tmpdir(), "plugin-source-test-"),
  );
  try {
    cpSync(SNAPSHOT_URL, dir, { recursive: true });
    fn(pathToFileURL(dir + "/"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("portable source snapshot pins README, all ten docs and Python metadata", () => {
  assert.equal(
    Object.keys(SOURCE_HASHES).filter((path) => path.startsWith("docs/"))
      .length,
    10,
  );
  assert.equal(Object.keys(SOURCE_HASHES).length, 12);
  for (const [path, expected] of Object.entries(SOURCE_HASHES)) {
    assert.equal(
      hash(readFileSync(new URL(path, SNAPSHOT_URL))),
      expected,
      path,
    );
  }
  assert.match(
    files["plugins/terrahash-autopilot/pyproject.toml"],
    /requires-python = ">=3\.12"/,
  );
  assert.deepEqual(Object.keys(source), [
    "sha",
    "shortSha",
    "prompt",
    "promptHash",
    "verifiedDate",
  ]);
  assert.equal(source.sha, SOURCE_SHA);
  assert.equal(source.shortSha, "2be9c02");
  assert.equal(source.verifiedDate, VERIFIED_DATE);
});

test("pure extractor preserves exact prompt bytes including final newline", () => {
  assert.equal(Buffer.byteLength(source.prompt), PROMPT_BYTES);
  assert.equal(PROMPT_BYTES, 764);
  assert.equal(source.prompt.includes("mcpServers"), false);
  assert.equal(hash(source.prompt), PROMPT_HASH);
  assert.ok(source.prompt.endsWith("\n"));
  const body = "  a\r\n\r\n b\t\r\n";
  assert.equal(
    extractAgentPrompt("## Agent prompt\r\n\r\n```text\r\n" + body + "```\r\n"),
    body,
  );
  assert.equal(
    extractAgentPrompt(
      "# Top\n## Agent prompt\n```text\nx\n```\n## Other\n```text\ny\n```\n",
    ),
    "x\n",
  );
});

test("extractor rejects missing, ambiguous or misplaced blocks", () => {
  for (const value of [
    "",
    "## Agent prompts\n```text\nx\n```",
    "## Agent prompt\n```sh\nx\n```",
    "## Agent prompt\n## Other\n```text\nx\n```",
    "## Agent prompt\n```text\nx\n```\n```text\ny\n```",
    "## Agent prompt\n```text\nx\n```\n## Agent prompt\n```text\ny\n```",
  ]) {
    assert.throws(() => extractAgentPrompt(value));
  }
});

test("loader fails closed for each mutated pinned file, including outside the prompt", () => {
  for (const path of Object.keys(SOURCE_HASHES))
    withSnapshot((url) => {
      writeFileSync(new URL(path, url), files[path] + "\n");
      assert.throws(() => loadPluginSource(url), /hash mismatch/);
    });
});

test("missing file, changed prompt, missing prompt and corrupt manifest cannot pass", () => {
  withSnapshot((url) => {
    rmSync(new URL("docs/hosts.md", url));
    assert.throws(() => loadPluginSource(url), /ENOENT/);
  });
  for (const change of [
    (text) => text.replace("## Agent prompt", "## Removed prompt"),
    (text) => text.replace("Connect to the TerraHash", "Connect to TerraHash"),
  ])
    withSnapshot((url) => {
      writeFileSync(new URL("README.md", url), change(files["README.md"]));
      assert.throws(() => loadPluginSource(url), /hash mismatch/);
    });
  withSnapshot((url) => {
    const manifestUrl = new URL("source-manifest.json", url);
    const manifest = JSON.parse(readFileSync(manifestUrl));
    manifest.files["README.md"] = "0".repeat(64);
    writeFileSync(manifestUrl, JSON.stringify(manifest));
    assert.throws(() => loadPluginSource(url), /manifest/);
  });
});

test("installation artifact is exactly reproducible and parsed prompt text matches source bytes", () => {
  assert.equal(html, renderInstallBody());
  assert.equal(parsed.code["install-agent-prompt"], source.prompt);
  assert.equal(hash(parsed.code["install-agent-prompt"]), PROMPT_HASH);
  assert.equal(
    parsed.code["install-pip"],
    files["README.md"].match(/```sh\n([\s\S]*?)```/)[1],
  );
  assert.equal(
    parsed.code["install-validate"],
    files["README.md"].match(/```bash\n([\s\S]*?)```/)[1],
  );
  assert.equal(
    parsed.code["install-claude-bridge"],
    files["docs/hosts.md"].match(/```json\n([\s\S]*?)```/)[1],
  );
  assert.equal(
    parsed.code["install-wallet-config"],
    files["docs/x402-wallet.md"].match(/```json\n([\s\S]*?)```/)[1],
  );
  assert.equal(
    parsed.code["install-doctor"],
    "autopilot-plugin doctor\nautopilot-plugin list-services\n",
  );
});

test("11-point TOC, semantic sections, unique targets and accessible copy controls", () => {
  assert.equal(parsed.toc, 11);
  assert.equal(parsed.sections, 11);
  assert.equal(parsed.headings.length, 11);
  assert.equal(parsed.ids.length, new Set(parsed.ids).size);
  for (const href of parsed.links.filter((link) => link.startsWith("#")))
    assert.ok(parsed.ids.includes(href.slice(1)), href);
  assert.equal(parsed.copies.length, Object.keys(parsed.code).length);
  for (const [type, id] of parsed.copies) {
    assert.equal(type, "button");
    assert.ok(Object.hasOwn(parsed.code, id), id);
  }
  assert.equal((html.match(/class="source-link"/g) || []).length, 11);
  const sourceLinks = parsed.links.filter((link) =>
    link.includes("github.com/"),
  );
  assert.ok(sourceLinks.length >= 11);
  for (const link of sourceLinks)
    assert.ok(link.includes(`/blob/${SOURCE_SHA}/`));
});

test("configuration copy block stays available when the agent prompt has no mcpServers object", () => {
  assert.equal(source.prompt.includes('"mcpServers"'), false);
  assert.equal(
    renderMcpConfigBlock(source.prompt).includes("install-placeholder-config"),
    false,
  );
  assert.match(
    renderMcpConfigBlock(PLACEHOLDER_MCP_CONFIG),
    /data-copy="install-placeholder-config"/,
  );
  assert.match(html, /data-copy="install-placeholder-config"/);
  assert.equal(html.includes(source.prompt), true);
});

test("placeholder configuration and wallet configuration have no extra fields", () => {
  assert.deepEqual(JSON.parse(parsed.code["install-placeholder-config"]), {
    mcpServers: {
      autopilot: { url: "${AUTOPILOT_MCP_URL}" },
      "btc-insights": { url: "${BTC_INSIGHTS_MCP_URL}" },
    },
  });
  assert.deepEqual(JSON.parse(parsed.code["install-wallet-config"]), {
    mcpServers: {
      "wallet-mcp": { url: "https://wallet-mcp.coinbase.com" },
    },
  });
});

test("content carries complete service and host evidence, prices and safety boundaries", () => {
  for (const tool of [
    "estimate_mining_profitability",
    "network_market_brief",
    "get_braiins_spot_orderbook",
    "get_braiins_spot_trades",
    "get_braiins_spot_bars",
    "get_braiins_spot_stats",
    "get_braiins_spot_settings",
    "get_derivatives_orderbook",
    "get_pool_hashrate",
    "get_network_overview",
  ])
    assert.ok(html.includes(tool), tool);
  for (const skill of [
    "connect-autopilot-mcp",
    "estimate-mining-profitability",
    "connect-btc-insights-mcp",
    "btc-network-overview",
    "connect-autopilot-a2a",
  ])
    assert.ok(html.includes(skill), skill);
  for (const required of [
    "Primary",
    "First-class docs",
    "Secondary",
    "Docs-only research",
    "Docs + example config",
    "Docs-only stub",
    "docs-only notes",
    "mcp-remote@0.17.4",
    "get_wallets",
    "approval mode",
    "initiate_x402_request",
    "complete_x402_request",
    "send_calls",
    "5000 atomic USDC ($0.005)",
    "eip155:8453",
    "22C6",
    "5000",
    "$0.005",
    "8 public paid tools",
    "2026-12-09",
    "2026-12-17",
    "Not published",
    "publishable: false",
    "2025-06-18",
    "0.3.0",
    "Autopilot's URL must be loopback (127.0.0.1, ::1, or localhost).",
    "Do not invent a public hostname.",
  ]) {
    assert.ok((html + parsed.text).includes(required), required);
  }
  assert.doesNotMatch(html, /\b38 tools\b/);
  assert.doesNotMatch(html, /10000 atomic USDC \(\$0\.01\)/);
  assert.doesNotMatch(html, /get_network_hashrate/);
  assert.doesNotMatch(
    parsed.text,
    /\bMVP\b|(?<!\/)\bv1\b(?!\/)|initial release|coming soon|phase\s*1|—/i,
  );
  assert.doesNotMatch(html, /<script\b|\sonclick=|\sstyle=/i);
});
