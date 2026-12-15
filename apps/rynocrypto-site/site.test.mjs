import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import worker from "./worker.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const ignore = require("ignore");
const root = new URL("./", import.meta.url);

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
  const ignorer = ignore().add([
    "/.assetsignore",
    "/_redirects",
    "/_headers",
    ...assetsIgnore.split("\n"),
  ]);
  assert.equal(ignorer.ignores(".well-known/security.txt"), false);
  assert.equal(ignorer.ignores(".well-known/"), false);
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
});
