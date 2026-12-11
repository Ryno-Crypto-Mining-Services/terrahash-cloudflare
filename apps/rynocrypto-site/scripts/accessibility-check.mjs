import { chromium } from "playwright-core";
import { createRequire } from "node:module";
import { readFile, writeFile, readdir, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const axe = require("axe-core");
const dir = new URL("../lab/accessibility/", import.meta.url);
await mkdir(dir, { recursive: true });
const result = {
  axeVersion: axe.version,
  axe: [],
  keyboard: [],
  weights: [],
  assets: {},
  copyScan: [],
};
const browser = await chromium.launch({
  executablePath:
    "/home/elvis/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  for (const width of [1440, 390]) {
    for (const route of ["/", "/install/", "/beta/"]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      const page = await context.newPage();
      const client = await context.newCDPSession(page);
      await client.send("Network.enable");
      await client.send("Network.setCacheDisabled", { cacheDisabled: true });
      await page.goto("http://127.0.0.1:8787" + route, {
        waitUntil: "networkidle",
      });
      await page.evaluate(axe.source);
      const report = await page.evaluate(
        async () =>
          await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          }),
      );
      result.axe.push({
        route,
        width,
        violations: report.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          description: v.description,
          nodes: v.nodes.map((n) => ({
            html: n.html,
            summary: n.failureSummary,
          })),
        })),
        incomplete: report.incomplete.map((v) => ({
          id: v.id,
          nodes: v.nodes.map((n) => ({
            html: n.html,
            summary: n.failureSummary,
          })),
        })),
        passes: report.passes.length,
      });
      const resources = await page.evaluate(() =>
        performance.getEntriesByType("resource").map((r) => ({
          name: new URL(r.name).pathname,
          transfer: r.transferSize,
          encoded: r.encodedBodySize,
          type: r.initiatorType,
        })),
      );
      const html = await (
        await context.request.get("http://127.0.0.1:8787" + route)
      ).body();
      const unique = new Map(resources.map((r) => [r.name, r]));
      result.weights.push({
        route,
        width,
        profile:
          "cold-cache unthrottled local; encoded body sizes, not field CWV",
        documentBytes: html.length,
        resourceBodyBytes: [...unique.values()].reduce(
          (n, r) => n + r.encoded,
          0,
        ),
        staticResourceBodyBytes: [...unique.values()]
          .filter((r) => !r.name.endsWith(".mp4") && !r.name.endsWith(".webm"))
          .reduce((n, r) => n + r.encoded, 0),
        resources: [...unique.values()],
      });
      if (route === "/") {
        await page.keyboard.press("Tab");
        let first = await page.evaluate(
          () => document.activeElement.textContent,
        );
        result.keyboard.push({
          width,
          check: "first Tab reaches skip link",
          passed: first === "Skip to content",
        });
        await page.keyboard.press("Enter");
        const hidden = [];
        for (let i = 0; i < 30; i++) {
          await page.keyboard.press("Tab");
          const state = await page.evaluate(() => {
            const e = document.activeElement;
            const c = getComputedStyle(e);
            const r = e.getBoundingClientRect();
            return {
              name:
                e.getAttribute("aria-label") ||
                e.textContent?.trim().slice(0, 60),
              opacity: c.opacity,
              width: r.width,
              height: r.height,
              visibility: c.visibility,
              outline: c.outlineStyle,
            };
          });
          if (
            state.opacity === "0" ||
            state.visibility === "hidden" ||
            state.width === 0 ||
            state.height === 0
          )
            hidden.push(state);
        }
        result.keyboard.push({
          width,
          check: "30 tab stops remain visible",
          passed: hidden.length === 0,
          hidden,
        });
      }
      await context.close();
    }
  }
  const noJS = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  const np = await noJS.newPage();
  await np.goto("http://127.0.0.1:8787/beta/");
  result.keyboard.push({
    check: "No-JS beta native submit disabled; method POST",
    passed:
      (await np.locator("[data-beta-submit]").isDisabled()) &&
      (await np.locator("form").getAttribute("method")) === "post",
  });
  await noJS.close();
  const reduced = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
  });
  const rp = await reduced.newPage();
  const media = [];
  rp.on("request", (r) => {
    if (/\.(mp4|webm)/.test(r.url())) media.push(r.url());
  });
  await rp.goto("http://127.0.0.1:8787/", { waitUntil: "networkidle" });
  await rp.locator(".close").scrollIntoViewIfNeeded();
  const resources = await rp.evaluate(() =>
    performance.getEntriesByType("resource").map((r) => ({
      name: new URL(r.name).pathname,
      encoded: r.encodedBodySize,
    })),
  );
  result.weights.push({
    route: "/",
    width: 390,
    reducedMotion: true,
    uniqueBodyBytes: [
      ...new Map(resources.map((r) => [r.name, r])).values(),
    ].reduce((n, r) => n + r.encoded, 0),
    mediaRequests: media,
  });
  await reduced.close();
  const root = new URL("../dist/", import.meta.url).pathname;
  const files = [];
  async function walk(p) {
    for (const entry of await readdir(p, { withFileTypes: true })) {
      const path = join(p, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push({ path, bytes: (await stat(path)).size });
    }
  }
  await walk(root);
  result.assets = {
    count: files.length,
    totalBytes: files.reduce((n, f) => n + f.bytes, 0),
    largest: [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 5),
    over25MiB: files.filter((f) => f.bytes > 25 * 1024 * 1024),
    privateFiles: files.filter((f) =>
      /worker\.js|beta-handler|source-manifest|logo-originals|\/content\//.test(
        f.path,
      ),
    ),
  };
  for (const file of files.filter((f) => f.path.endsWith(".html"))) {
    const text = await readFile(file.path, "utf8");
    const prose = text
      .replace(/<pre[\s\S]*?<\/pre>/g, "")
      .replace(/<[^>]*>/g, " ");
    const forbidden = [
      ...prose.matchAll(
        /\bMVP\b|\binitial release\b|\bcoming soon\b|\bphase 1\b|It does not operate your fleet|Six other names|Charters only|Not implemented|\u2014/gi,
      ),
    ].map((m) => m[0]);
    result.copyScan.push({ path: file.path, forbidden });
  }
} finally {
  await browser.close();
  await writeFile(
    new URL("results.json", dir),
    JSON.stringify(result, null, 2),
  );
}
const violations = result.axe.reduce((n, r) => n + r.violations.length, 0);
console.log(
  JSON.stringify(
    {
      violations,
      axe: result.axe,
      keyboard: result.keyboard,
      weights: result.weights.map(({ resources, ...r }) => r),
      assets: result.assets,
      copyScan: result.copyScan,
    },
    null,
    2,
  ),
);
if (
  violations ||
  result.keyboard.some((c) => !c.passed) ||
  result.assets.over25MiB.length ||
  result.assets.privateFiles.length ||
  result.copyScan.some((r) => r.forbidden.length)
)
  process.exitCode = 1;
