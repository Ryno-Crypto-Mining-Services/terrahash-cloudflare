import { readFile } from "node:fs/promises";
import {
  assertDeployRefIsDefaultBranch,
  assertEnvironmentProtection,
  fetchAllDeploymentBranchPolicies,
} from "./lib/deployment-environment.mjs";
import { APPROVED_SMOKE_HOSTNAME } from "./lib/smoke-check.mjs";

const LIVE_PUBLIC_EDGE_WORKER = "terrahash-edge-gateway-public-staging";
const EXPECTED_ACCOUNT_ID = "e6537b26b3f9444de8e670aa4442fd6e";

const {
  CLOUDFLARE_DEPLOYMENTS_ENABLED,
  CLOUDFLARE_WORKER_URL,
  CLOUDFLARE_ACCOUNT_ID,
  DEPLOY_ENVIRONMENT,
  GITHUB_API_URL = "https://api.github.com",
  GITHUB_REF,
  GITHUB_REF_NAME,
  GITHUB_REF_TYPE,
  GITHUB_REPOSITORY,
  GITHUB_TOKEN,
  REQUIRE_DEPLOYMENT_URL,
} = process.env;

if (CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true") {
  throw new Error(
    "Cloudflare deployments are disabled; the repository activation variable is not true.",
  );
}
if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !DEPLOY_ENVIRONMENT || !GITHUB_REF) {
  throw new Error("Required GitHub deployment context is unavailable.");
}
if (!["staging", "production"].includes(DEPLOY_ENVIRONMENT)) {
  throw new Error(
    "Only the staging and production environments are supported.",
  );
}
if (!/^[^/]+\/[^/]+$/.test(GITHUB_REPOSITORY)) {
  throw new Error("The GitHub repository context is malformed.");
}

const config = JSON.parse(
  await readFile(
    new URL("../apps/edge-gateway/wrangler.json", import.meta.url),
    "utf8",
  ),
);
const workerConfig = config.env?.[DEPLOY_ENVIRONMENT];
const resolvedAccountId =
  workerConfig?.account_id &&
  workerConfig.account_id !== "REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID"
    ? workerConfig.account_id
    : CLOUDFLARE_ACCOUNT_ID;
if (
  !/^[a-f0-9]{32}$/i.test(resolvedAccountId ?? "") ||
  workerConfig?.name?.startsWith("setup-required-")
) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} Worker account/name placeholders must be replaced.`,
  );
}
if (
  DEPLOY_ENVIRONMENT === "production" &&
  resolvedAccountId.toLowerCase() !== EXPECTED_ACCOUNT_ID
) {
  throw new Error(
    "production must target the rynocrypto.com zone account (wrangler account_id or CLOUDFLARE_ACCOUNT_ID).",
  );
}
if (
  DEPLOY_ENVIRONMENT === "production" &&
  workerConfig?.name !== LIVE_PUBLIC_EDGE_WORKER
) {
  throw new Error(`production must deploy Worker ${LIVE_PUBLIC_EDGE_WORKER}.`);
}
if (config.keep_vars !== true) {
  throw new Error(
    "keep_vars must be true so Dashboard ORIGIN_* / CF_ACCESS_* vars are not wiped on deploy.",
  );
}
if (
  DEPLOY_ENVIRONMENT === "production" &&
  workerConfig?.vars &&
  "ORIGIN_BASE_URL" in workerConfig.vars
) {
  throw new Error(
    "production must not ship ORIGIN_BASE_URL in wrangler vars; Dashboard owns live origin config.",
  );
}
const hasRoutes =
  (Array.isArray(workerConfig?.routes) && workerConfig.routes.length > 0) ||
  (typeof workerConfig?.routes === "string" && workerConfig.routes.length > 0);
const dashboardManagedPublicEdge =
  workerConfig?.name === LIVE_PUBLIC_EDGE_WORKER &&
  workerConfig?.workers_dev === false &&
  !hasRoutes;
const hasConfiguredEndpoint =
  workerConfig?.workers_dev === true || hasRoutes || dashboardManagedPublicEdge;
if (!hasConfiguredEndpoint) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} Worker has no explicitly approved public endpoint.`,
  );
}
if (REQUIRE_DEPLOYMENT_URL === "true") {
  if (!CLOUDFLARE_WORKER_URL) {
    throw new Error(
      "CLOUDFLARE_WORKER_URL is not configured for this environment.",
    );
  }
  const workerUrl = new URL(CLOUDFLARE_WORKER_URL);
  if (
    workerUrl.protocol !== "https:" ||
    workerUrl.username ||
    workerUrl.password ||
    workerUrl.hostname !== APPROVED_SMOKE_HOSTNAME
  ) {
    throw new Error(
      `CLOUDFLARE_WORKER_URL must be https://${APPROVED_SMOKE_HOSTNAME}.`,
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
  `Verified deployment branch policy (${branchMode}) for ${DEPLOY_ENVIRONMENT}.`,
);
