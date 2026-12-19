import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import worker from "./worker.js";

const execFileAsync = promisify(execFile);
const root = new URL("./", import.meta.url);

// Same default exclusions Wrangler applies, plus lines from .assetsignore.
// Patterns this helper does not understand fail the test instead of matching nothing.
function assetIgnored(pattern, relativePath) {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  const body = trimmed.startsWith("!") ? trimmed.slice(1) : trimmed;
  const name = relativePath.split("/").at(-1);
  if (body.includes("*") && !body.startsWith("*.")) {
    throw new Error(`Unhandled .assetsignore pattern: ${pattern}`);
  }
  if (body.startsWith("*.")) return name.endsWith(body.slice(1));
  if (body.includes("/")) {
    const pathPattern = body.replace(/^\//, "");
    const directory = pathPattern.endsWith("/")
      ? pathPattern.slice(0, -1)
      : pathPattern;
    return (
      relativePath === directory || relativePath.startsWith(`${directory}/`)
    );
  }
  return (
    name === body ||
    relativePath === body ||
    relativePath.startsWith(`${body}/`)
  );
}

const SECURITY_TXT = `# Security contact for Ryno Crypto Mining Services
# Covers rynocrypto.com, discovery.rynocrypto.com and x402.rynocrypto.com,
# including the TerraHash BTC Insights MCP endpoint.

Contact: https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/security/advisories/new
Expires: 2027-12-14T23:59:59-07:00
Preferred-Languages: en
Canonical: https://rynocrypto.com/.well-known/security.txt
Policy: https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/blob/main/SECURITY.md
`;

const GLAMA =
  "https://glama.ai/mcp/connectors/com.rynocrypto.x402/terra-hash-btc-insights";

test("security.txt is the published RFC 9116 document", async () => {
  const bytes = await readFile(new URL("src/.well-known/security.txt", root));
  assert.equal(Buffer.from(SECURITY_TXT).equals(bytes), true);
  assert.equal(bytes.at(-1), 0x0a);
  assert.match(bytes.toString("utf8"), /^Contact: /m);
  assert.match(bytes.toString("utf8"), /^Expires: /m);
  assert.match(bytes.toString("utf8"), /^Canonical: /m);
});

test(".assetsignore does not drop .well-known/security.txt", async () => {
  const assetsIgnore = await readFile(
    new URL("src/.assetsignore", root),
    "utf8",
  );
  const patterns = [
    "/.assetsignore",
    "/_redirects",
    "/_headers",
    ...assetsIgnore.split("\n"),
  ];
  assert.equal(
    patterns.some((pattern) =>
      assetIgnored(pattern, ".well-known/security.txt"),
    ),
    false,
  );
  assert.equal(assetIgnored("*.md", "robots.txt"), false);
  assert.equal(assetIgnored("*.md", "notes.md"), true);
  assert.equal(assetIgnored("out", "out/index.html"), true);
});

test("GET /.well-known/security.txt is 200 text/plain utf-8", async () => {
  const body = await readFile(new URL("src/.well-known/security.txt", root));
  let assetPath;
  const res = await worker.fetch(
    new Request("https://rynocrypto.com/.well-known/security.txt"),
    {
      ASSETS: {
        fetch(request) {
          assetPath = new URL(request.url).pathname;
          return new Response(body, {
            status: 200,
            headers: { "content-type": "text/plain" },
          });
        },
      },
    },
  );
  assert.equal(assetPath, "/.well-known/security.txt");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  const text = await res.text();
  assert.match(text, /^Contact: /m);
  assert.match(text, /^Expires: /m);
  assert.match(text, /^Canonical: /m);
});

test("other assets keep the content type from the asset response", async () => {
  const res = await worker.fetch(new Request("https://rynocrypto.com/"), {
    ASSETS: {
      fetch() {
        return new Response("<p>ok</p>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
});

test("build publishes security.txt and the Glama links", async () => {
  await execFileAsync(process.execPath, ["scripts/build.mjs"], {
    cwd: fileURLToPath(root),
  });
  const built = await readFile(new URL("dist/.well-known/security.txt", root));
  const source = await readFile(new URL("src/.well-known/security.txt", root));
  assert.equal(Buffer.from(source).equals(built), true);
  const headers = await readFile(new URL("dist/_headers", root), "utf8");
  assert.match(
    headers,
    /\/\.well-known\/security\.txt\n {2}Content-Type: text\/plain; charset=utf-8/,
  );
  const home = await readFile(new URL("dist/index.html", root), "utf8");
  assert.match(
    home,
    new RegExp(
      `rel="noopener noreferrer">Agent docs</a><a href="${GLAMA}" rel="noopener noreferrer">Glama listing</a>`,
    ),
  );
  assert.match(home, /<script src="\/gtm-bootstrap\.js"><\/script>/);
  assert.match(
    home,
    /<noscript><iframe src="https:\/\/www\.googletagmanager\.com\/ns\.html\?id=GTM-KQ3Q5QKN"/,
  );
  assert.ok(!home.includes("No analytics. No tracking."));
  assert.match(headers, /https:\/\/www\.googletagmanager\.com/);
  assert.match(headers, /https:\/\/\*\.googletagmanager\.com/);
  assert.match(headers, /https:\/\/\*\.analytics\.google\.com/);
  assert.ok(!headers.includes("unsafe-inline"));
  assert.ok(!headers.includes("sha256-"));
  const bootstrap = await readFile(
    new URL("dist/gtm-bootstrap.js", root),
    "utf8",
  );
  assert.match(bootstrap, /event:\s*"gtm\.js"/);
  assert.match(bootstrap, /"gtm\.start"/);
  assert.match(bootstrap, /GTM-KQ3Q5QKN/);
  const install = await readFile(
    new URL("dist/install/index.html", root),
    "utf8",
  );
  assert.match(
    install,
    new RegExp(
      `Also listed on Glama: <a href="${GLAMA}" rel="noopener noreferrer">TerraHash BTC Insights</a>`,
    ),
  );
  assert.match(install, /<script src="\/gtm-bootstrap\.js"><\/script>/);
  assert.match(install, /googletagmanager\.com\/ns\.html\?id=GTM-KQ3Q5QKN/);
  assert.match(install, />BTC Insights MCP endpoint<\/a/);
  assert.match(install, />x402 gateway host<\/a/);
  assert.ok(
    !install.includes(
      ">https://x402.rynocrypto.com/v1/paid/mcp/btc-insights</a",
    ),
  );
});

const LLMS_PAGES = [
  "https://rynocrypto.com/",
  "https://rynocrypto.com/how-it-works/",
  "https://rynocrypto.com/install/",
  "https://rynocrypto.com/beta/",
  "https://rynocrypto.com/source/",
  "https://rynocrypto.com/company/",
  "https://rynocrypto.com/contact/",
  "https://rynocrypto.com/.well-known/security.txt",
];

function builtPathForUrl(url) {
  const parsed = new URL(url);
  if (parsed.origin !== "https://rynocrypto.com") return null;
  if (parsed.pathname === "/") return "dist/index.html";
  if (parsed.pathname.endsWith("/")) {
    return `dist${parsed.pathname}index.html`;
  }
  return `dist${parsed.pathname}`;
}

test("built llms.txt follows the llmstxt layout and internal URLs resolve", async () => {
  await execFileAsync(process.execPath, ["scripts/build.mjs"], {
    cwd: fileURLToPath(root),
  });
  for (const name of ["llms.txt", "llms-full.txt"]) {
    const text = await readFile(new URL(`dist/${name}`, root), "utf8");
    assert.match(text, /^# .+/m);
    assert.match(text, /^> .+/m);
    const links = [...text.matchAll(/\[([^\]]+)\]\((https:[^)]+)\)/g)];
    assert.ok(links.length >= 1, `${name} needs at least one Markdown link`);
    for (const [, , href] of links) {
      if (href === "https://discovery.rynocrypto.com/") continue;
      assert.ok(
        LLMS_PAGES.includes(href),
        `${name} links unexpected URL ${href}`,
      );
      const rel = builtPathForUrl(href);
      assert.ok(rel, href);
      await readFile(new URL(rel, root));
    }
    for (const href of LLMS_PAGES) {
      assert.match(text, new RegExp(`\\]\\(${href.replaceAll("/", "\\/")}\\)`));
    }
  }
  const headers = await readFile(new URL("dist/_headers", root), "utf8");
  assert.match(
    headers,
    /\/llms\.txt\n {2}Content-Type: text\/plain; charset=utf-8/,
  );
  assert.match(
    headers,
    /\/llms-full\.txt\n {2}Content-Type: text\/plain; charset=utf-8/,
  );
});

test("site.css font files exist in dist/fonts", async () => {
  await execFileAsync(process.execPath, ["scripts/build.mjs"], {
    cwd: fileURLToPath(root),
  });
  const css = await readFile(new URL("dist/site.css", root), "utf8");
  const fonts = [...css.matchAll(/url\((\/fonts\/[^)]+)\)/g)].map(
    (match) => match[1],
  );
  assert.ok(fonts.length >= 1, "site.css must reference at least one font");
  for (const font of new Set(fonts)) {
    await readFile(new URL(`dist${font}`, root));
  }
});

test("home and contact use descriptive x402 link text and LCP hints", async () => {
  await execFileAsync(process.execPath, ["scripts/build.mjs"], {
    cwd: fileURLToPath(root),
  });
  const home = await readFile(new URL("dist/index.html", root), "utf8");
  const contact = await readFile(
    new URL("dist/contact/index.html", root),
    "utf8",
  );
  for (const html of [home, contact]) {
    assert.match(html, />BTC Insights MCP endpoint<\/a/);
    assert.match(html, />x402 gateway host<\/a/);
    assert.ok(
      !html.includes(
        ">https://x402.rynocrypto.com/v1/paid/mcp/btc-insights</a",
      ),
    );
    assert.ok(!html.includes(">https://x402.rynocrypto.com</a"));
  }
  assert.match(
    home,
    /rel="preload"[\s\S]*as="image"[\s\S]*hero-blend-poster-20261211\.webp[\s\S]*fetchpriority="high"/,
  );
  assert.match(home, /preload="metadata"/);
  assert.ok(!home.includes('preload="auto"'));
  const sitemap = await readFile(new URL("dist/sitemap.xml", root), "utf8");
  assert.match(sitemap, /https:\/\/rynocrypto.com\/how-it-works\//);
  assert.match(sitemap, /https:\/\/rynocrypto.com\/install\//);
  assert.doesNotMatch(
    sitemap,
    /https:\/\/rynocrypto.com\/(how-it-works|beta|source|company|contact)</,
  );
});

test("GET /llms.txt is 200 text/plain utf-8", async () => {
  const body = await readFile(new URL("src/llms.txt", root));
  let assetPath;
  const res = await worker.fetch(
    new Request("https://rynocrypto.com/llms.txt"),
    {
      ASSETS: {
        fetch(request) {
          assetPath = new URL(request.url).pathname;
          return new Response(body, {
            status: 200,
            headers: { "content-type": "text/plain" },
          });
        },
      },
    },
  );
  assert.equal(assetPath, "/llms.txt");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
});
