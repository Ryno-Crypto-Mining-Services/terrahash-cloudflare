/**
 * Local route curl helper against wrangler dev (default http://127.0.0.1:8791).
 */
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.DISCOVERY_BASE || "http://127.0.0.1:8791";
const manifest = JSON.parse(
  await readFile(resolve(root, "src/generated/route-manifest.json"), "utf8"),
);

const rows = [];
for (const path of manifest.paths) {
  const res = await fetch(base + path, { method: "GET" });
  rows.push({
    path,
    status: res.status,
    contentType: res.headers.get("content-type"),
  });
}

console.log(JSON.stringify({ base, rows }, null, 2));
const bad = rows.filter((r) => r.status !== 200);
if (bad.length) {
  console.error("non-200 routes", bad);
  process.exit(1);
}
