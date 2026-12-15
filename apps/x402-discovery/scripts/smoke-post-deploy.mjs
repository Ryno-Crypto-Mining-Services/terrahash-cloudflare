#!/usr/bin/env node
/**
 * Post-deploy smoke for Elvis — unpaid only. Never pays, signs, or calls facilitator /validate.
 *
 * Usage:
 *   node scripts/smoke-post-deploy.mjs baseline
 *   node scripts/smoke-post-deploy.mjs compare [baseline.json]
 *   node scripts/smoke-post-deploy.mjs discovery   # probes discovery host routes
 *
 * Captures status + selected headers for existing x402 gateway endpoints.
 * Root GET/HEAD on the gateway is expected to change from 404 → 302 after the
 * zone Single Redirect is applied; compare special-cases that transition.
 */
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "smoke-out");
const GATEWAY = process.env.X402_GATEWAY_BASE || "https://x402.rynocrypto.com";
const DISCOVERY =
  process.env.DISCOVERY_BASE || "https://discovery.rynocrypto.com";
const MCP = `${GATEWAY}/v1/paid/mcp/btc-insights`;
const DISCOVERY_LOCATION = `${DISCOVERY.replace(/\/$/, "")}/`;

async function probe(name, init) {
  const res = await fetch(init.url, {
    method: init.method || "GET",
    headers: init.headers || {},
    body: init.body,
    redirect: "manual",
  });
  const paymentRequired = res.headers.get("payment-required");
  const contentType = res.headers.get("content-type");
  const location = res.headers.get("location");
  let bodyText = "";
  try {
    bodyText = await res.text();
  } catch {
    bodyText = "";
  }
  let paymentSummary = null;
  if (paymentRequired) {
    try {
      const json = JSON.parse(
        Buffer.from(paymentRequired, "base64").toString("utf8"),
      );
      const accepts = Array.isArray(json.accepts) ? json.accepts[0] : null;
      paymentSummary = {
        x402Version: json.x402Version,
        scheme: accepts?.scheme,
        network: accepts?.network,
        amount: accepts?.amount,
        payTo: accepts?.payTo,
        asset: accepts?.asset,
      };
    } catch {
      paymentSummary = { parseError: true, headerLen: paymentRequired.length };
    }
  }
  return {
    name,
    url: init.url,
    status: res.status,
    contentType,
    location,
    paymentSummary,
    bodyPrefix: bodyText.slice(0, 200),
  };
}

async function captureGateway() {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const probes = [
    await probe("healthz", { url: `${GATEWAY}/healthz` }),
    await probe("root", { url: `${GATEWAY}/` }),
    await probe("skill.md", { url: `${GATEWAY}/skill.md` }),
    await probe("server_discover", {
      url: MCP,
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
      }),
    }),
    await probe("tools_list", {
      url: MCP,
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    }),
    await probe("tools_call_unpaid", {
      url: MCP,
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_pool_hashrate",
          arguments: { currency_type: "BTC" },
        },
      }),
    }),
  ];
  return {
    capturedAt: new Date().toISOString(),
    gateway: GATEWAY,
    discovery: DISCOVERY,
    note: "Unpaid only. Never send payment headers. Never call facilitator /validate.",
    probes,
  };
}

function compare(baseline, current) {
  const issues = [];
  const byName = Object.fromEntries(baseline.probes.map((p) => [p.name, p]));
  for (const cur of current.probes) {
    const base = byName[cur.name];
    if (!base) {
      issues.push(`missing baseline probe ${cur.name}`);
      continue;
    }

    if (cur.name === "root") {
      // Intentional: pre-redirect 404 → post-redirect 302 to discovery.
      if (cur.status !== 302) {
        issues.push(
          `root expected 302 after redirect rule, got ${cur.status} (baseline was ${base.status})`,
        );
      }
      const loc = cur.location || "";
      if (loc !== DISCOVERY_LOCATION && loc !== DISCOVERY) {
        issues.push(
          `root Location expected ${DISCOVERY_LOCATION}, got ${loc || "(none)"}`,
        );
      }
      continue;
    }

    if (base.status !== cur.status) {
      issues.push(`${cur.name} status ${base.status} → ${cur.status}`);
    }
    if (cur.name === "tools_call_unpaid") {
      const b = base.paymentSummary;
      const c = cur.paymentSummary;
      for (const key of [
        "x402Version",
        "scheme",
        "network",
        "amount",
        "payTo",
      ]) {
        if (b?.[key] !== c?.[key]) {
          issues.push(`${cur.name} payment.${key} ${b?.[key]} → ${c?.[key]}`);
        }
      }
    }
  }
  return issues;
}

async function captureDiscovery() {
  const manifest = JSON.parse(
    await readFile(resolve(root, "src/generated/route-manifest.json"), "utf8"),
  );
  const base = DISCOVERY.replace(/\/$/, "");
  const rows = [];
  for (const path of manifest.paths) {
    const res = await fetch(base + path, { method: "GET", redirect: "manual" });
    rows.push({
      path,
      status: res.status,
      contentType: res.headers.get("content-type"),
    });
  }
  return { base, rows };
}

const mode = process.argv[2] || "baseline";
await mkdir(outDir, { recursive: true });

if (mode === "baseline") {
  const snap = await captureGateway();
  const path = resolve(outDir, "baseline.json");
  await writeFile(path, JSON.stringify(snap, null, 2) + "\n");
  console.log(`wrote ${path}`);
  console.log(
    JSON.stringify(
      snap.probes.map((p) => ({
        name: p.name,
        status: p.status,
        location: p.location,
        payment: p.paymentSummary,
      })),
      null,
      2,
    ),
  );
  process.exit(0);
}

if (mode === "compare") {
  const baselinePath = process.argv[3] || resolve(outDir, "baseline.json");
  const baseline = JSON.parse(await readFile(baselinePath, "utf8"));
  const current = await captureGateway();
  const currentPath = resolve(outDir, "compare.json");
  await writeFile(currentPath, JSON.stringify(current, null, 2) + "\n");
  const issues = compare(baseline, current);
  if (issues.length) {
    console.error("SMOKE DIFF:");
    for (const i of issues) console.error("-", i);
    process.exit(1);
  }
  console.log(
    "smoke compare ok — unpaid gateway probes match baseline (root expects 302 → discovery)",
  );
  process.exit(0);
}

if (mode === "discovery") {
  const snap = await captureDiscovery();
  const path = resolve(outDir, "discovery.json");
  await writeFile(path, JSON.stringify(snap, null, 2) + "\n");
  console.log(`wrote ${path}`);
  console.log(JSON.stringify(snap, null, 2));
  const bad = snap.rows.filter((r) => r.status !== 200);
  if (bad.length) {
    console.error("discovery smoke: non-200 routes", bad);
    process.exit(1);
  }
  console.log(
    `discovery smoke ok — ${snap.rows.length} routes on ${snap.base}`,
  );
  process.exit(0);
}

console.error(
  "usage: smoke-post-deploy.mjs baseline|compare|discovery [baseline.json]",
);
process.exit(2);
