import { cp, rm, readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { resolve, relative, sep, join } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  loadPluginSource,
  loadInstallBody,
  PROMPT_HASH as PINNED_PROMPT_HASH,
} from "./plugin-source.mjs";
import { loadLiveX402Offer } from "../../../scripts/lib/x402-live-offer.mjs";
import {
  GTM_BOOTSTRAP_JS,
  GTM_HEAD_SNIPPET,
  GTM_NOSCRIPT_SNIPPET,
} from "../tracking.mjs";

const root = resolve(import.meta.dirname, "..");
const src = resolve(root, "src");
const dist = resolve(root, "dist");

const plugin = await loadPluginSource();
if (plugin.sha !== "2be9c02a1b14d21983f297b6f4c6599cf5bd9773")
  throw new Error("Unexpected plugin commit");
const prompt = plugin.prompt;
const promptHash = createHash("sha256").update(prompt).digest("hex");
if (promptHash !== PINNED_PROMPT_HASH)
  throw new Error("Agent prompt changed unexpectedly");

const liveOffer = loadLiveX402Offer();
const offerDir = resolve(root, "content/generated");
await mkdir(offerDir, { recursive: true });
await writeFile(
  resolve(offerDir, "live-x402-offer.json"),
  JSON.stringify(
    {
      endpointUrl: liveOffer.endpointUrl,
      amountAtomic: liveOffer.amountAtomic,
      amountUsd: liveOffer.amountUsd,
      network: liveOffer.network,
      payTo: liveOffer.payTo,
      assetAddress: liveOffer.assetAddress,
      toolNames: liveOffer.toolNames,
      toolCount: liveOffer.tools.length,
      session: false,
      source: "scripts/lib/x402-live-offer.mjs",
    },
    null,
    2,
  ) + "\n",
);
const escape = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const header = `<a class="skip" href="#main">Skip to content</a><header class="site-header"><a class="company-mark" href="/" aria-label="Ryno Crypto Mining Services home"><img src="/assets/facility/ryno-20261211.webp" width="70" height="70" alt="Ryno Crypto Mining Services company logo"><span>Ryno Crypto<br>Mining Services</span></a><nav aria-label="Site"><a href="/">Autopilot</a><a href="/how-it-works/">How it works</a><a href="/install/">Install</a><a href="/beta/" class="nav-apply">Apply for private beta ↗</a></nav></header>`;
const external = (href, label) =>
  `<a href="${href}" rel="noopener noreferrer">${label}</a>`;
const footer = `<footer class="site-footer"><div class="footer-brand"><img src="/assets/facility/ryno-20261211.webp" width="88" height="88" alt="Ryno Crypto Mining Services"><span>Ryno Crypto Mining Services<br>Bitcoin mining, considered.</span></div><div class="footer-brand footer-product"><img src="/assets/facility/autopilot-20261211.webp" width="88" height="88" alt="TerraHash Autopilot product mark"><span>TerraHash Autopilot<br>Planning and operations.</span></div><div class="footer-brand"><img src="/assets/facility/stack-20261211.webp" width="88" height="88" alt="TerraHash Stack logo"><span>Part of the<br>TerraHash Stack.</span></div><div class="footer-links">${external("https://x.com/RynoMining", "X · @RynoMining")}${external("https://x.com/TerraHashIntel", "X feed (@TerraHashIntel)")}${external("https://www.moltbook.com/u/ryno_cryptoclaw", "Moltbook")}${external("https://discovery.rynocrypto.com/", "Agent docs")}${external("https://glama.ai/mcp/connectors/com.rynocrypto.x402/terra-hash-btc-insights", "Glama listing")}${external("https://www.facebook.com/people/Ryno-Crypto-Mining-Services/61583538154575/", "Facebook")}${external("https://www.youtube.com/channel/UCQxX-_FZ8NUIFK1MdSse2AQ", "YouTube")}${external("https://bsky.app/profile/rynocrypto.bsky.social", "Bluesky · @rynocrypto.bsky.social")}${external("https://www.linkedin.com/company/109889068/", "LinkedIn")}<a href="mailto:contact@rynocrypto.com">contact@rynocrypto.com</a><a href="/source/">Sources</a><a href="/company/">Company</a><a href="/contact/">Contact and privacy</a>${external("https://github.com/Ryno-Crypto-Mining-Services/", "GitHub")}${external("https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin", "Plugin repository")}</div></footer>`;
function processHtml(html, route) {
  let out = html
    .replace("<!--SITE_HEADER-->", header)
    .replace("<!--SITE_FOOTER-->", footer)
    .replace("<!--AGENT_PROMPT-->", escape(prompt))
    .replace("<!--PLUGIN_SHORT_SHA-->", plugin.sha.slice(0, 7));
  if (!out.includes('rel="icon"'))
    out = out.replace(
      "</head>",
      '<link rel="icon" href="/assets/facility/autopilot-20261211.webp"></head>',
    );
  if (!out.includes('src="/gtm-bootstrap.js"')) {
    out = out.replace("</head>", `${GTM_HEAD_SNIPPET}</head>`);
  }
  if (!out.includes("googletagmanager.com/ns.html?id=GTM-KQ3Q5QKN")) {
    out = out.replace(/<body([^>]*)>/, `<body$1>${GTM_NOSCRIPT_SNIPPET}`);
  }
  out = out.replaceAll(
    `href="${route}"`,
    `href="${route}" aria-current="page"`,
  );
  if (out.includes("<!--AGENT_PROMPT-->") || out.includes("<!--SITE_HEADER-->"))
    throw new Error("Unfilled template");
  return out;
}
// Reproducible generated output only; no Worker source, source snapshots, raw media or lab artifacts become assets.
await rm(dist, { recursive: true, force: true });
await cp(src, dist, {
  recursive: true,
  filter: (source) => {
    const parts = relative(src, source).split(sep);
    if (parts[0] === "assets" && parts.length >= 2 && parts[1] !== "facility")
      return false;
    if (
      parts[0] === "fonts" &&
      parts.length >= 2 &&
      !parts[1].endsWith(".woff2")
    )
      return false;
    return true;
  },
});
async function walk(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) await walk(path);
    else if (item.name.endsWith(".html")) {
      const rel = relative(dist, path).replaceAll(sep, "/");
      const route =
        rel === "index.html" ? "/" : "/" + rel.replace(/index\.html$/, "");
      await writeFile(path, processHtml(await readFile(path, "utf8"), route));
    }
  }
}
await walk(dist);
const bootstrapPath = join(dist, "gtm-bootstrap.js");
const bootstrapOnDisk = await readFile(bootstrapPath, "utf8");
if (bootstrapOnDisk !== GTM_BOOTSTRAP_JS) {
  throw new Error(
    "dist/gtm-bootstrap.js must match scripts/lib/gtm-tracking.mjs GTM_BOOTSTRAP_JS",
  );
}
const installBody = loadInstallBody()
  .replaceAll("<pre>", '<pre tabindex="0">')
  .replaceAll(
    "<table>",
    '<div class="table-scroll" tabindex="0" role="region" aria-label="Installation reference table"><table>',
  )
  .replaceAll("</table>", "</table></div>");
const install = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Install the read-only plugin | TerraHash Autopilot</title><meta name="description" content="Source-pinned installation instructions, host support, read-only tools, protocol pins and security guidance."><link rel="canonical" href="https://rynocrypto.com/install/"><link rel="stylesheet" href="/scrollcraft.css"><link rel="stylesheet" href="/site.css"><script src="/copy.js" defer></script></head><body><!--SITE_HEADER--><main id="main" class="page-main wrap"><div class="page-title"><div><h1>Install the<br>read-only plugin.</h1><p>Last verified against plugin SHA <code>${plugin.sha}</code> on ${plugin.verifiedDate}.</p></div><img src="/assets/facility/autopilot-20261211.webp" width="160" height="160" alt="TerraHash Autopilot product mark"></div><p class="source-note">Commands are provided for you to run. Building this site does not install the plugin or call its services.</p><p class="source-note">Agents get instructions, the agent skill, and paid MCP endpoint documentation at <a href="https://discovery.rynocrypto.com/" rel="noopener noreferrer">discovery.rynocrypto.com</a>. The agent skill is <a href="https://discovery.rynocrypto.com/skills/terrahash-btc-insights/SKILL.md" rel="noopener noreferrer">terrahash-btc-insights</a>. The BTC Insights MCP endpoint is <a href="https://x402.rynocrypto.com/v1/paid/mcp/btc-insights" rel="noopener noreferrer">BTC Insights MCP endpoint</a>. <a href="https://x402.rynocrypto.com/" rel="noopener noreferrer">x402 gateway host</a> redirects to discovery.rynocrypto.com.</p><p class="source-note">Also listed on Glama: <a href="https://glama.ai/mcp/connectors/com.rynocrypto.x402/terra-hash-btc-insights" rel="noopener noreferrer">TerraHash BTC Insights</a>.</p><p class="source-note">Bug reports and service issue reports belong on the <a href="https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/issues" rel="noopener noreferrer">plugin issue tracker</a>. Questions and general discussion go to <a href="https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/discussions" rel="noopener noreferrer">GitHub Discussions</a>.</p><div class="doc-body">${installBody}</div><p role="status" aria-live="polite" data-copy-status class="copy-status"></p></main><!--SITE_FOOTER--></body></html>`;
await mkdir(join(dist, "install"), { recursive: true });
await writeFile(
  join(dist, "install/index.html"),
  processHtml(install, "/install/"),
);
const fonts =
  (await readFile(join(root, "content/archivo-font.css"), "utf8")) +
  "\n" +
  (await readFile(join(root, "content/geist-font.css"), "utf8"));
await writeFile(
  join(dist, "site.css"),
  fonts + "\n" + (await readFile(join(src, "site.css"), "utf8")),
);

async function minifyStatic(file) {
  const esbuild = resolve(root, "../../node_modules/esbuild/bin/esbuild");
  const outfile = file.replace(/(\.[^.]+)$/, ".min$1");
  const result = spawnSync(
    esbuild,
    ["--minify", `--outfile=${outfile}`, file],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `esbuild minify failed for ${file}: ${result.stderr || result.stdout}`,
    );
  }
  await writeFile(file, await readFile(outfile));
  await rm(outfile);
}
await minifyStatic(join(dist, "scrollcraft.js"));
await minifyStatic(join(dist, "scrollcraft.css"));
await minifyStatic(join(dist, "site.css"));
await mkdir(join(root, "lab"), { recursive: true });
await writeFile(
  join(root, "lab/build-evidence.json"),
  JSON.stringify(
    {
      pluginSha: plugin.sha,
      promptBytes: Buffer.byteLength(prompt),
      promptSha256: promptHash,
      source: "src + content, no network or plugin execution",
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log(
  `Built rynocrypto-site, plugin ${plugin.sha}, exact prompt ${Buffer.byteLength(prompt)} bytes / ${promptHash}`,
);
