/**
 * Fail-closed preflight for path-filtered Worker deploy workflows.
 *
 * Unlike check-deployment-environment.mjs (edge-gateway-specific), this gate
 * validates a named Worker from WRANGLER_CONFIG / EXPECTED_WORKER_NAME and
 * accepts dedicated GitHub Environments (production-<worker>) or shared
 * `production` when listed in ALLOWED_DEPLOY_ENVIRONMENTS.
 */
import { readFile } from "node:fs/promises";
import {
  assertDeployRefIsDefaultBranch,
  assertEnvironmentProtection,
  fetchAllDeploymentBranchPolicies,
} from "./lib/deployment-environment.mjs";

const {
  CLOUDFLARE_DEPLOYMENTS_ENABLED,
  DEPLOY_ENVIRONMENT,
  GITHUB_API_URL = "https://api.github.com",
  GITHUB_REF,
  GITHUB_REF_NAME,
  GITHUB_REF_TYPE,
  GITHUB_REPOSITORY,
  GITHUB_TOKEN,
  ALLOWED_DEPLOY_ENVIRONMENTS,
  EXPECTED_WORKER_NAME,
  WRANGLER_CONFIG,
  WRANGLER_ENV,
  FORBID_ROUTES,
} = process.env;

if (CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true") {
  throw new Error(
    "Cloudflare deployments are disabled; the repository activation variable is not true.",
  );
}
if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !DEPLOY_ENVIRONMENT || !GITHUB_REF) {
  throw new Error("Required GitHub deployment context is unavailable.");
}
if (!EXPECTED_WORKER_NAME || !WRANGLER_CONFIG || !ALLOWED_DEPLOY_ENVIRONMENTS) {
  throw new Error(
    "EXPECTED_WORKER_NAME, WRANGLER_CONFIG, and ALLOWED_DEPLOY_ENVIRONMENTS are required.",
  );
}
if (!/^[^/]+\/[^/]+$/.test(GITHUB_REPOSITORY)) {
  throw new Error("The GitHub repository context is malformed.");
}

const allowed = ALLOWED_DEPLOY_ENVIRONMENTS.split(",")
  .map((value) => value.trim())
  .filter(Boolean);
if (!allowed.includes(DEPLOY_ENVIRONMENT)) {
  throw new Error(
    `Unsupported deploy environment "${DEPLOY_ENVIRONMENT}"; allowed: ${allowed.join(", ")}.`,
  );
}

const configSource = await readFile(
  new URL(`../${WRANGLER_CONFIG}`, import.meta.url),
  "utf8",
);
const config = parseWranglerConfig(configSource);
const workerConfig =
  WRANGLER_ENV && WRANGLER_ENV.length > 0 ? config.env?.[WRANGLER_ENV] : config;
if (!workerConfig || typeof workerConfig !== "object") {
  throw new Error(
    WRANGLER_ENV
      ? `Wrangler env "${WRANGLER_ENV}" is missing from ${WRANGLER_CONFIG}.`
      : `Wrangler config ${WRANGLER_CONFIG} is missing a top-level Worker definition.`,
  );
}
const workerName = workerConfig.name ?? config.name;
if (workerName !== EXPECTED_WORKER_NAME) {
  throw new Error(
    `Expected Worker name ${EXPECTED_WORKER_NAME}, found ${workerName ?? "(missing)"}.`,
  );
}
if (FORBID_ROUTES === "true") {
  const hasRoutes =
    (Array.isArray(workerConfig.routes) && workerConfig.routes.length > 0) ||
    (Array.isArray(config.routes) && config.routes.length > 0);
  if (hasRoutes) {
    throw new Error(
      `${WRANGLER_CONFIG} must not declare routes (zone routes are API-managed).`,
    );
  }
}

const headers = {
  Accept: "application/vnd.github+json",
  Authorization: "Bearer " + GITHUB_TOKEN,
  "X-GitHub-Api-Version": "2026-03-10",
};

async function get(path) {
  const response = await fetch(`${GITHUB_API_URL}${path}`, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(
      `GitHub protection settings could not be verified (HTTP ${response.status}).`,
    );
  }
  return response.json();
}

const repository = await get(`/repos/${GITHUB_REPOSITORY}`);
assertDeployRefIsDefaultBranch({
  defaultBranch: repository.default_branch,
  githubRef: GITHUB_REF,
  githubRefName: GITHUB_REF_NAME,
  githubRefType: GITHUB_REF_TYPE,
});

const environmentPath = `/repos/${GITHUB_REPOSITORY}/environments/${encodeURIComponent(DEPLOY_ENVIRONMENT)}`;
const environment = await get(environmentPath);

/** @type {{ defaultBranch: string, customBranchPolicies?: unknown }} */
const protectionOptions = { defaultBranch: repository.default_branch };
if (
  environment?.deployment_branch_policy?.protected_branches === false &&
  environment?.deployment_branch_policy?.custom_branch_policies === true
) {
  protectionOptions.customBranchPolicies =
    await fetchAllDeploymentBranchPolicies(get, environmentPath);
}

assertEnvironmentProtection(environment, DEPLOY_ENVIRONMENT, protectionOptions);

const branchMode =
  environment?.deployment_branch_policy?.custom_branch_policies === true
    ? `selected-branch allow list including default branch (${repository.default_branch})`
    : "protected-branches-only";
console.log(
  `Verified deployment branch policy (${branchMode}) for ${DEPLOY_ENVIRONMENT} → ${EXPECTED_WORKER_NAME}.`,
);

/**
 * @param {string} source
 * @returns {Record<string, unknown>}
 */
function parseWranglerConfig(source) {
  const jsonish = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(jsonish);
}
