import { readFile } from "node:fs/promises";

const {
  CLOUDFLARE_DEPLOYMENTS_ENABLED,
  CLOUDFLARE_WORKER_URL,
  DEPLOY_ENVIRONMENT,
  GITHUB_API_URL = "https://api.github.com",
  GITHUB_REF_NAME,
  GITHUB_REPOSITORY,
  GITHUB_TOKEN,
  REQUIRE_DEPLOYMENT_URL,
} = process.env;

if (CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true") {
  throw new Error(
    "Cloudflare deployments are disabled; the repository activation variable is not true.",
  );
}
if (
  !GITHUB_TOKEN ||
  !GITHUB_REPOSITORY ||
  !DEPLOY_ENVIRONMENT ||
  !GITHUB_REF_NAME
) {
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
if (
  !/^[a-f0-9]{32}$/i.test(workerConfig?.account_id ?? "") ||
  workerConfig?.name?.startsWith("setup-required-")
) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} Worker account/name placeholders must be replaced.`,
  );
}
const hasConfiguredEndpoint =
  workerConfig?.workers_dev === true ||
  (Array.isArray(workerConfig?.routes) && workerConfig.routes.length > 0) ||
  (typeof workerConfig?.routes === "string" && workerConfig.routes.length > 0);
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
    workerUrl.password
  ) {
    throw new Error("CLOUDFLARE_WORKER_URL must be an approved HTTPS URL.");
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
if (GITHUB_REF_NAME !== repository.default_branch) {
  throw new Error("Deployments are restricted to the verified default branch.");
}

const environmentPath = `/repos/${GITHUB_REPOSITORY}/environments/${encodeURIComponent(DEPLOY_ENVIRONMENT)}`;
const environment = await get(environmentPath);
const reviewerRule = environment.protection_rules?.find(
  (rule) => rule.type === "required_reviewers" && rule.reviewers?.length > 0,
);
if (!reviewerRule) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} environment has no verifiable required-reviewer rule.`,
  );
}

// When the API exposes prevent_self_review, require it so the same account
// cannot both push/merge to main and self-approve the production deploy.
if (
  Object.prototype.hasOwnProperty.call(environment, "prevent_self_review") &&
  environment.prevent_self_review !== true
) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} environment must set prevent_self_review=true.`,
  );
}

const branchPolicy = environment.deployment_branch_policy;
if (
  branchPolicy?.protected_branches !== true ||
  branchPolicy?.custom_branch_policies !== false
) {
  throw new Error(
    `The ${DEPLOY_ENVIRONMENT} environment must be restricted to protected branches.`,
  );
}

console.log(
  `Verified required reviewers and protected-branch restrictions for ${DEPLOY_ENVIRONMENT}.`,
);
