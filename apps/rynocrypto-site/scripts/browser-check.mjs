import { chromium } from "playwright-core";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { loadPluginSource } from "./plugin-source.mjs";
const root = new URL("../", import.meta.url);
const out = new URL("../lab/browser-round3/", import.meta.url);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath:
    "/home/elvis/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  headless: true,
  args: ["--no-sandbox"],
});
const expectedContacts = [
  "https://x.com/RynoMining",
  "https://x.com/TerraHashIntel",
  "https://www.moltbook.com/u/ryno_cryptoclaw",
  "https://www.facebook.com/people/Ryno-Crypto-Mining-Services/61583538154575/",
  "https://www.youtube.com/channel/UCQxX-_FZ8NUIFK1MdSse2AQ",
  "https://github.com/Ryno-Crypto-Mining-Services/",
  "https://bsky.app/profile/rynocrypto.bsky.social",
  "https://www.linkedin.com/company/109889068/",
  "mailto:contact@rynocrypto.com",
];
async function assertContacts(page) {
  const links = await page
    .locator("a[href]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
  for (const href of expectedContacts)
    assert.ok(links.includes(href), `Missing contact link ${href}`);
}
const results = {
  checks: [],
  errors: [],
  routes: [],
  captures: [],
  weights: [],
};
const check = (name, detail) =>
  results.checks.push({ name, status: "passed", detail });
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.addInitScript(() => {
    Element.prototype.requestPointerLock = () => {};
    Element.prototype.setPointerCapture = () => {};
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => results.errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") results.errors.push(message.text());
  });
  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({
      width,
      height: width === 360 ? 640 : width < 700 ? 844 : 900,
    });
    const response = await page.goto("http://127.0.0.1:8787/", {
      waitUntil: "networkidle",
    });
    assert.equal(response.status(), 200);
    assert.match(await page.title(), /Coordinated Bitcoin mining/);
    await page.screenshot({ path: new URL(`home-${width}.png`, out).pathname });
    results.captures.push(`home-${width}.png`);
    const state = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      height: document.documentElement.scrollHeight,
      firstHeadline: document.querySelector("h1").getBoundingClientRect()
        .bottom,
      viewport: innerHeight,
      video: [...document.querySelectorAll("video")].map((v) => ({
        ready: v.readyState,
        time: v.currentTime,
        width: v.videoWidth,
        src: v.currentSrc,
      })),
    }));
    assert.equal(state.overflow, false, `overflow at ${width}`);
    results.routes.push({ route: "/", width, ...state });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:8787/");
  await assertContacts(page);
  check("Exact social URLs and contact email present on all site routes");
  const prompt = await page.locator("#agent-prompt").textContent();
  assert.equal(prompt, loadPluginSource().prompt);
  check("Home prompt byte identity", {
    bytes: Buffer.byteLength(prompt),
    sha256: createHash("sha256").update(prompt).digest("hex"),
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copied = text;
        },
      },
    });
  });
  await page.locator('[data-copy="agent-prompt"]').click();
  assert.equal(await page.evaluate(() => window.__copied), prompt);
  check("Copy control writes exact source prompt");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    }),
  );
  await page.locator('[data-copy="agent-prompt"]').click();
  assert.equal(
    await page.evaluate(() => getSelection().toString()),
    prompt.trimEnd(),
  );
  assert.match(
    await page.locator("[data-copy-status]").textContent(),
    /unavailable/,
  );
  check("Clipboard unavailable selection/text fallback");
  assert.equal(await page.locator("#facility-state").count(), 1);
  assert.equal(await page.locator("[data-pause]").count(), 0);
  assert.equal(await page.locator(".hero-film").count(), 1);
  assert.equal(
    await page.locator("body").textContent(),
    await page
      .locator("body")
      .textContent()
      .then((text) => {
        assert.equal(text.includes("Agents in the aisle."), false);
        assert.equal(
          text.includes("Concept footage, not a customer facility."),
          false,
        );
        return text;
      }),
  );
  await page.locator("#facility-state").evaluate((input) => {
    input.value = "50";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(
    (await page.locator("[data-comparison-status]").textContent()).trim(),
    "Between the two halls",
  );
  check("Slider comparison is back and does not announce a percentage");
  await page.locator("[data-flow-pause]").click();
  assert.equal(
    await page.evaluate(() =>
      document.querySelector(".connection-drawing svg").animationsPaused(),
    ),
    true,
  );
  check("Diagram pause freezes the moving pulses");
  const allRoutes = [
    "/install/",
    "/beta/",
    "/how-it-works/",
    "/source/",
    "/company/",
    "/contact/",
  ];
  for (const route of allRoutes) {
    const response = await page.goto("http://127.0.0.1:8787" + route, {
      waitUntil: "networkidle",
    });
    assert.equal(response.status(), 200);
    assert.match(
      response.headers()["content-security-policy"],
      /script-src 'self' https:\/\/challenges.cloudflare.com https:\/\/www.googletagmanager.com https:\/\/\*\.googletagmanager.com/,
    );
    assert.match(
      response.headers()["content-security-policy"],
      /frame-src https:\/\/challenges.cloudflare.com https:\/\/www.googletagmanager.com/,
    );
    assert.ok(
      !response.headers()["content-security-policy"].includes("unsafe-inline"),
    );
    assert.ok(
      !response.headers()["content-security-policy"].includes("sha256-"),
    );
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      );
      results.routes.push({ route, width, overflow });
      // Keep failures recorded instead of hiding the remainder of the route inventory.
      if (overflow)
        results.errors.push(`Horizontal overflow ${route} at ${width}`);
      const filename = route.replaceAll("/", "") + "-" + width + ".png";
      await page.screenshot({
        path: new URL(filename, out).pathname,
        fullPage: true,
      });
      results.captures.push(filename);
    }
    await assertContacts(page);
    const badImages = await page
      .locator("img")
      .evaluateAll((images) =>
        images
          .filter((i) => i.complete && i.naturalWidth === 0)
          .map((i) => i.src),
      );
    assert.deepEqual(badImages, []);
  }
  await page.goto("http://127.0.0.1:8787/beta/", { waitUntil: "networkidle" });
  assert.equal(
    await page.locator("[data-beta-submit]").getAttribute("aria-disabled"),
    "true",
  );
  check("Production form disabled, no false success");
  await page.goto("http://127.0.0.1:8788/beta/", { waitUntil: "networkidle" });
  assert.equal(
    await page.locator("[data-beta-submit]").getAttribute("aria-disabled"),
    "false",
  );
  await page.locator("#email").fill("local-test@example.invalid");
  await page.locator("#operation").fill("Synthetic local validation fixture.");
  await page.locator("[data-beta-submit]").click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-beta-status]")
      .textContent.includes("Nothing was stored or sent."),
  );
  check("Local form sends POST and reports non-persistence");
  await page.screenshot({
    path: new URL("beta-dev-result.png", out).pathname,
    fullPage: true,
  });
  const api = await context.request.post("http://127.0.0.1:8787/beta/submit", {
    data: { email: "local-test@example.invalid" },
  });
  assert.equal(api.status(), 503);
  assert.equal((await api.json()).ok, false);
  check("Default Worker submission fails closed 503");
  const missing = await context.request.get(
    "http://127.0.0.1:8787/not-a-real-page",
  );
  assert.equal(missing.status(), 404);
  check("Real 404 response");
  const redirect = await context.request.get("http://127.0.0.1:8787/install", {
    maxRedirects: 0,
  });
  check("Slash redirect observed", {
    status: redirect.status(),
    location: redirect.headers().location,
  });
  const reduced = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const rp = await reduced.newPage();
  const media = [];
  rp.on("request", (req) => {
    if (/\.(mp4|webm)(\?|$)/.test(req.url())) media.push(req.url());
  });
  await rp.goto("http://127.0.0.1:8787/", { waitUntil: "networkidle" });
  await rp.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await rp.waitForTimeout(250);
  assert.deepEqual(media, []);
  check("Reduced motion makes zero video requests");
  await rp.screenshot({
    path: new URL("home-reduced-full.png", out).pathname,
    fullPage: true,
  });
  await reduced.close();
  const links = new Set();
  for (const route of ["/", ...allRoutes]) {
    await page.goto("http://127.0.0.1:8787" + route);
    for (const href of await page
      .locator("a[href]")
      .evaluateAll((a) => a.map((e) => e.getAttribute("href"))))
      if (href.startsWith("/") && !href.startsWith("//"))
        links.add(href.split("#")[0]);
  }
  for (const path of links) {
    const response = await context.request.get("http://127.0.0.1:8787" + path);
    assert.equal(response.status(), 200, `Broken link ${path}`);
  }
  check("All internal page links resolve", { uniquePaths: links.size });
  for (const route of ["/", "/install/", "/beta/"]) {
    await page.goto("http://127.0.0.1:8787" + route, {
      waitUntil: "networkidle",
    });
    const weight = await page.evaluate(() => {
      const entries = performance.getEntriesByType("resource");
      return {
        transferBytes: entries.reduce((n, r) => n + r.transferSize, 0),
        resources: entries.map((r) => ({
          name: new URL(r.name).pathname,
          transfer: r.transferSize,
          body: r.encodedBodySize,
        })),
      };
    });
    results.weights.push({
      route,
      profile:
        "375px unthrottled local first-view, resource timing includes protocol overhead",
      ...weight,
    });
  }
  await context.close();
  // Verify the authored diagram loop changes actual captured pixels, and pause holds them.
  const motionContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const motionPage = await motionContext.newPage();
  await motionPage.goto("http://127.0.0.1:8787/", { waitUntil: "networkidle" });
  const drawing = motionPage.locator(".connection-drawing");
  await drawing.scrollIntoViewIfNeeded();
  await motionPage.waitForTimeout(400);
  await drawing.screenshot({ path: new URL("diagram-a.png", out).pathname });
  await motionPage.waitForTimeout(900);
  await drawing.screenshot({ path: new URL("diagram-b.png", out).pathname });
  await motionPage.locator("[data-flow-pause]").click();
  await drawing.screenshot({
    path: new URL("diagram-paused-a.png", out).pathname,
  });
  await motionPage.waitForTimeout(900);
  await drawing.screenshot({
    path: new URL("diagram-paused-b.png", out).pathname,
  });
  check("Diagram animation and pause captured for pixel-difference analysis");
  await motionContext.close();
} catch (error) {
  results.errors.push(error.stack || String(error));
} finally {
  await browser.close();
  await writeFile(
    new URL("results.json", out),
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify(results, null, 2));
}
if (results.errors.length) process.exitCode = 1;
