/**
 * Capture previous / newly deployed Worker version IDs for GITHUB_STEP_SUMMARY.
 *
 * Usage:
 *   node scripts/record-worker-versions.mjs before
 *   node scripts/record-worker-versions.mjs after
 *   node scripts/record-worker-versions.mjs summary
 *
 * Env:
 *   WRANGLER_CONFIG, WRANGLER_ENV (optional), EXPECTED_WORKER_NAME
 *   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
 *   GITHUB_ENV / GITHUB_STEP_SUMMARY (Actions)
 *   WRANGLER_OUTPUT_FILE_PATH (optional; prefer after deploy)
 */
import { appendFile, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
if (!["before", "after", "summary"].includes(mode)) {
  throw new Error("usage: record-worker-versions.mjs before|after|summary");
}

const {
  WRANGLER_CONFIG,
  WRANGLER_ENV = "",
  EXPECTED_WORKER_NAME,
  GITHUB_ENV,
  GITHUB_STEP_SUMMARY,
  GITHUB_SHA = "(unknown)",
  DEPLOY_ENVIRONMENT = "(unset)",
  WRANGLER_OUTPUT_FILE_PATH,
  JOB_STATUS = "unknown",
} = process.env;

if (!WRANGLER_CONFIG || !EXPECTED_WORKER_NAME) {
  throw new Error("WRANGLER_CONFIG and EXPECTED_WORKER_NAME are required.");
}

const root = fileURLToPath(new URL("..", import.meta.url));
const wranglerCli = resolve(root, "node_modules/wrangler/bin/wrangler.js");

if (mode === "before") {
  const previous = await resolveCurrentVersionId();
  await writeGithubEnv({
    PREVIOUS_WORKER_VERSION_ID: previous,
  });
  console.log(`Previous Worker version: ${previous}`);
  process.exit(0);
}

if (mode === "after") {
  let next = await readVersionFromOutputFile(WRANGLER_OUTPUT_FILE_PATH);
  if (next === "unknown") {
    next = await resolveCurrentVersionId();
  }
  await writeGithubEnv({
    NEW_WORKER_VERSION_ID: next,
  });
  console.log(`New Worker version: ${next}`);
  process.exit(0);
}

const previous = process.env.PREVIOUS_WORKER_VERSION_ID || "unknown";
const next = process.env.NEW_WORKER_VERSION_ID || "unknown";
if (!GITHUB_STEP_SUMMARY) {
  console.log(
    JSON.stringify(
      {
        worker: EXPECTED_WORKER_NAME,
        environment: DEPLOY_ENVIRONMENT,
        commit: GITHUB_SHA,
        previousVersionId: previous,
        newVersionId: next,
        status: JOB_STATUS,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

await appendFile(
  GITHUB_STEP_SUMMARY,
  [
    `## Cloudflare deployment — ${EXPECTED_WORKER_NAME}`,
    `- Commit: \`${GITHUB_SHA}\``,
    `- GitHub Environment: \`${DEPLOY_ENVIRONMENT}\``,
    `- Workflow result: \`${JOB_STATUS}\``,
    `- Previous Worker version ID: \`${previous}\``,
    `- Newly deployed Worker version ID: \`${next}\``,
    "",
  ].join("\n"),
);
console.log("Wrote Worker version IDs to GITHUB_STEP_SUMMARY.");

/**
 * @returns {Promise<string>}
 */
async function resolveCurrentVersionId() {
  const args = [
    wranglerCli,
    "deployments",
    "status",
    "--json",
    "--config",
    WRANGLER_CONFIG,
  ];
  if (WRANGLER_ENV) {
    args.push("--env", WRANGLER_ENV);
  }
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    console.warn(
      `Could not read current deployment status (${result.status}): ${detail.slice(0, 400)}`,
    );
    return "unknown";
  }
  return extractVersionId(result.stdout) || "unknown";
}

/**
 * @param {string | undefined} outputPath
 * @returns {Promise<string>}
 */
async function readVersionFromOutputFile(outputPath) {
  if (!outputPath) return "unknown";
  try {
    const text = await readFile(outputPath, "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const row = JSON.parse(trimmed);
        if (
          (row.type === "deploy" ||
            row.type === "version-upload" ||
            row.type === "version-deploy") &&
          typeof row.version_id === "string" &&
          row.version_id.length > 0
        ) {
          return row.version_id;
        }
      } catch {
        // ignore non-JSON lines
      }
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}

/**
 * @param {string} stdout
 * @returns {string | undefined}
 */
function extractVersionId(stdout) {
  const text = stdout.trim();
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text);
    return pickVersionId(parsed);
  } catch {
    // Some Wrangler builds print a JSON object after log lines.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return pickVersionId(JSON.parse(text.slice(start, end + 1)));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function pickVersionId(value) {
  if (!value || typeof value !== "object") return undefined;
  const record = /** @type {Record<string, unknown>} */ (value);
  if (typeof record.version_id === "string") return record.version_id;
  if (typeof record.id === "string" && record.id.includes("-")) {
    return record.id;
  }
  const versions = record.versions;
  if (Array.isArray(versions) && versions[0]) {
    const first = /** @type {Record<string, unknown>} */ (versions[0]);
    if (typeof first.version_id === "string") return first.version_id;
    if (typeof first.id === "string") return first.id;
  }
  const deployment = record.deployment;
  if (deployment && typeof deployment === "object") {
    return pickVersionId(deployment);
  }
  return undefined;
}

/**
 * @param {Record<string, string>} values
 */
async function writeGithubEnv(values) {
  if (!GITHUB_ENV) {
    for (const [key, value] of Object.entries(values)) {
      console.log(`${key}=${value}`);
    }
    return;
  }
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  await appendFile(GITHUB_ENV, lines.join("\n") + "\n");
}
