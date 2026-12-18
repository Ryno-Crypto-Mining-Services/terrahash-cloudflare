import { readdir, readFile } from "node:fs/promises";
import { parseDocument } from "yaml";

const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
const files = (await readdir(workflowDirectory)).filter((file) =>
  file.endsWith(".yml"),
);
const workflows = new Map();

for (const file of files) {
  const source = await readFile(new URL(file, workflowDirectory), "utf8");
  const document = parseDocument(source);
  if (document.errors.length) {
    throw new Error(
      `${file}: ${document.errors.map((error) => error.message).join("; ")}`,
    );
  }
  workflows.set(file, { source, value: document.toJS({ schema: "core" }) });
  for (const match of source.matchAll(/uses:\s*([^\s#]+)/g)) {
    if (!/@[0-9a-f]{40}$/i.test(match[1])) {
      throw new Error(
        `${file}: action reference is not pinned to a full commit SHA: ${match[1]}`,
      );
    }
  }
}

const ci = workflows.get("ci.yml");
if (
  !ci ||
  !Object.hasOwn(ci.value.on ?? {}, "pull_request") ||
  !Object.hasOwn(ci.value.on ?? {}, "push") ||
  !Object.hasOwn(ci.value.on ?? {}, "workflow_dispatch")
) {
  throw new Error("CI must run on pull requests and pushes.");
}
if (
  /wrangler\s+deploy|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID/.test(ci.source)
) {
  throw new Error("CI must not deploy or receive Cloudflare credentials.");
}

const deploy = workflows.get("deploy.yml");
const deployJob = deploy?.value.jobs?.deploy;
const preflightJob = deploy?.value.jobs?.preflight;
const stepNames = deployJob?.steps?.map((step) => step.name) ?? [];
const tokenStep = deployJob?.steps?.find(
  (step) => step.env?.CLOUDFLARE_API_TOKEN !== undefined,
);
const deployTriggers = Object.keys(deploy?.value.on ?? {});
const pushTrigger = deploy?.value.on?.push;
const environmentCheck = await readFile(
  new URL("../scripts/check-deployment-environment.mjs", import.meta.url),
  "utf8",
);
const environmentProtection = await readFile(
  new URL("../scripts/lib/deployment-environment.mjs", import.meta.url),
  "utf8",
);
if (
  !deploy ||
  !deployTriggers.includes("workflow_dispatch") ||
  !deployTriggers.includes("push") ||
  deployTriggers.some(
    (event) => event !== "workflow_dispatch" && event !== "push",
  ) ||
  !Array.isArray(pushTrigger?.branches) ||
  !pushTrigger.branches.includes("main") ||
  !deploy.source.includes("CLOUDFLARE_DEPLOYMENTS_ENABLED") ||
  !deploy.source.includes("check-deployment-environment.mjs") ||
  !deploy.source.includes("npm run deploy") ||
  !deploy.source.includes("secrets.CLOUDFLARE_ACCOUNT_ID") ||
  !(
    deploy.source.includes("inputs.environment || 'production'") ||
    deploy.source.includes('inputs.environment || "production"')
  ) ||
  !preflightJob?.steps?.some((step) =>
    step.run?.includes("check-deployment-environment.mjs"),
  ) ||
  preflightJob.steps.some(
    (step) => step.env?.CLOUDFLARE_API_TOKEN !== undefined,
  ) ||
  !deployJob?.needs?.includes("preflight") ||
  !String(deployJob?.environment ?? "").includes("inputs.environment") ||
  !String(deployJob?.environment ?? "").includes("production") ||
  !tokenStep ||
  stepNames.indexOf("Validate the exact deployment commit") >=
    stepNames.indexOf(tokenStep.name) ||
  stepNames.indexOf("Re-verify activation and environment protection") >=
    stepNames.indexOf(tokenStep.name) ||
  deployJob.steps.some((step) => step["continue-on-error"] === true)
) {
  throw new Error(
    "CD must stay fail-closed: workflow_dispatch + main push, disabled by default, protection-checked.",
  );
}
const smokeStep = deployJob?.steps?.find((step) =>
  step.run?.includes("smoke-check.mjs"),
);
if (
  (deploy.source.match(/secrets\.CLOUDFLARE_API_TOKEN/g) ?? []).length !== 1 ||
  /if:\s*\$\{\{\s*secrets\./.test(deploy.source) ||
  deploy.source.includes("secrets.HCP_BWS_ACCESS_TOKEN") ||
  deploy.source.includes("bitwarden/sm-action@") ||
  deploy.source.includes("env.CLOUDFLARE_API_TOKEN ||") ||
  !smokeStep?.env?.CF_ACCESS_CLIENT_ID ||
  !smokeStep?.env?.CF_ACCESS_CLIENT_SECRET ||
  !String(smokeStep.env.CF_ACCESS_CLIENT_ID).includes(
    "secrets.CF_ACCESS_CLIENT_ID",
  ) ||
  !String(smokeStep.env.CF_ACCESS_CLIENT_SECRET).includes(
    "secrets.CF_ACCESS_CLIENT_SECRET",
  ) ||
  !environmentCheck.includes('CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true"') ||
  !environmentCheck.includes("repository.default_branch") ||
  !environmentCheck.includes("assertEnvironmentProtection") ||
  !environmentCheck.includes("!hasConfiguredEndpoint") ||
  !environmentCheck.includes("keep_vars") ||
  !environmentCheck.includes("terrahash-edge-gateway-public-staging") ||
  !environmentProtection.includes("branchPolicy == null") ||
  !environmentProtection.includes("custom_branch_policies === true") ||
  !environmentProtection.includes("customPoliciesAllowDefaultBranch") ||
  !environmentProtection.includes("fetchAllDeploymentBranchPolicies") ||
  !environmentProtection.includes("assertDeployRefIsDefaultBranch") ||
  !environmentProtection.includes('policy.type !== "branch"') ||
  !environmentCheck.includes("assertDeployRefIsDefaultBranch") ||
  !environmentCheck.includes("fetchAllDeploymentBranchPolicies") ||
  !environmentCheck.includes("GITHUB_REF") ||
  environmentProtection.includes('rule.type === "required_reviewers"') ||
  environmentProtection.includes("reviewerRule.prevent_self_review") ||
  !environmentProtection.includes("deployment-branch-policies")
) {
  throw new Error(
    "CD must fail closed before Cloudflare credentials are used (no secrets-in-if).",
  );
}

const secretScan = workflows.get("secret-scan.yml");
if (
  !secretScan ||
  !secretScan.source.includes("trufflesecurity/trufflehog@") ||
  !secretScan.source.includes("--no-verification") ||
  /GITLEAKS_LICENSE|CLOUDFLARE_API_TOKEN|secrets\./.test(secretScan.source) ||
  secretScan.value.permissions?.contents !== "read"
) {
  throw new Error(
    "Secret scanning must be read-only and must not validate candidate credentials.",
  );
}

const dependencyReview = workflows.get("dependency-review.yml");
if (
  dependencyReview?.value.jobs?.["dependency-review"]?.if !==
  "vars.DEPENDENCY_REVIEW_ENABLED == 'true'"
) {
  throw new Error(
    "Dependency Review must be gated on explicit repository feature support.",
  );
}

/**
 * Shared fail-closed checks for path-filtered Worker deploy workflows.
 *
 * @param {string} file
 * @param {{
 *   concurrencyGroup: string,
 *   githubEnvironment: string,
 *   workerName: string,
 *   pathIncludes: string[],
 *   deployNeedle: string,
 *   requireKeepVars?: boolean,
 *   requireEnvProduction?: boolean,
 *   smokeNeedle: string,
 * }} options
 */
function assertPathFilteredDeploy(file, options) {
  const workflow = workflows.get(file);
  if (!workflow) {
    throw new Error(`Missing path-filtered deploy workflow: ${file}`);
  }
  const triggers = Object.keys(workflow.value.on ?? {});
  const pushTrigger = workflow.value.on?.push;
  const paths = pushTrigger?.paths ?? [];
  const preflight = workflow.value.jobs?.preflight;
  const deployJob = workflow.value.jobs?.deploy;
  const tokenSteps =
    deployJob?.steps?.filter(
      (step) => step.env?.CLOUDFLARE_API_TOKEN !== undefined,
    ) ?? [];
  const stepNames = deployJob?.steps?.map((step) => step.name) ?? [];
  const firstTokenIndex = Math.min(
    ...tokenSteps.map((step) => stepNames.indexOf(step.name)),
  );
  const deployRuns =
    deployJob?.steps
      ?.map((step) => step.run)
      .filter((run) => typeof run === "string" && /\bdeploy\b/.test(run))
      .join("\n") ?? "";

  if (
    !triggers.includes("workflow_dispatch") ||
    !triggers.includes("push") ||
    triggers.some(
      (event) => event !== "workflow_dispatch" && event !== "push",
    ) ||
    !Array.isArray(pushTrigger?.branches) ||
    !pushTrigger.branches.includes("main") ||
    !Array.isArray(paths) ||
    !options.pathIncludes.every((path) => paths.includes(path)) ||
    !workflow.source.includes("CLOUDFLARE_DEPLOYMENTS_ENABLED") ||
    !workflow.source.includes("check-worker-deployment-environment.mjs") ||
    !workflow.source.includes("record-worker-versions.mjs") ||
    !workflow.source.includes(options.deployNeedle) ||
    !workflow.source.includes(options.smokeNeedle) ||
    !workflow.source.includes(options.workerName) ||
    workflow.value.permissions?.contents !== "read" ||
    workflow.value.permissions?.actions !== "read" ||
    workflow.value.concurrency?.group !== options.concurrencyGroup ||
    workflow.value.concurrency?.["cancel-in-progress"] !== false ||
    options.concurrencyGroup === "deploy-production" ||
    String(deployJob?.environment ?? "") !== options.githubEnvironment ||
    !preflight?.steps?.some((step) =>
      step.run?.includes("check-worker-deployment-environment.mjs"),
    ) ||
    preflight.steps.some(
      (step) => step.env?.CLOUDFLARE_API_TOKEN !== undefined,
    ) ||
    !deployJob?.needs?.includes("preflight") ||
    tokenSteps.length === 0 ||
    stepNames.indexOf("Re-verify activation and environment protection") >=
      firstTokenIndex ||
    stepNames.indexOf("Install locked dependencies") >= firstTokenIndex ||
    deployJob.steps.some((step) => step["continue-on-error"] === true) ||
    /if:\s*\$\{\{\s*secrets\./.test(workflow.source) ||
    /pull_request_target/.test(workflow.source) ||
    /rollback/.test(workflow.source.toLowerCase()) ||
    workflow.source.includes("echo ${{ secrets.") ||
    (options.requireEnvProduction &&
      !workflow.source.includes("--env production")) ||
    (options.requireKeepVars !== false &&
      !/(?:^|\s)--keep-vars(?:\s|$)/m.test(deployRuns))
  ) {
    throw new Error(
      `${file} must stay fail-closed: path-filtered main push + workflow_dispatch, dedicated concurrency, --keep-vars on deploy, no secrets-in-if.`,
    );
  }
}

assertPathFilteredDeploy("deploy-x402-gateway.yml", {
  concurrencyGroup: "deploy-x402-gateway-production",
  githubEnvironment: "production-x402-gateway",
  workerName: "terrahash-x402-gateway-production",
  pathIncludes: [
    "apps/x402-gateway/**",
    "package.json",
    "package-lock.json",
    "scripts/wrangler.mjs",
    ".node-version",
    ".github/workflows/deploy-x402-gateway.yml",
  ],
  deployNeedle:
    "npm run deploy -w @terrahash/x402-gateway -- --env production --keep-vars",
  requireKeepVars: true,
  requireEnvProduction: true,
  smokeNeedle: "smoke-x402-gateway-deploy.mjs",
});

assertPathFilteredDeploy("deploy-x402-discovery.yml", {
  concurrencyGroup: "deploy-x402-discovery-production",
  githubEnvironment: "production-x402-discovery",
  workerName: "terrahash-x402-discovery",
  pathIncludes: [
    "apps/x402-discovery/**",
    "scripts/lib/x402-live-offer.mjs",
    "scripts/lib/decision6-paid-tools.mjs",
    "apps/x402-gateway/config/**",
    "package.json",
    "package-lock.json",
    "scripts/wrangler.mjs",
    ".node-version",
    ".github/workflows/deploy-x402-discovery.yml",
  ],
  deployNeedle: "npm run deploy -w @terrahash/x402-discovery -- --keep-vars",
  requireKeepVars: true,
  smokeNeedle: "smoke:post-deploy",
});

assertPathFilteredDeploy("deploy-rynocrypto-site.yml", {
  concurrencyGroup: "deploy-rynocrypto-site-production",
  githubEnvironment: "production-rynocrypto-site",
  workerName: "rynocrypto-site",
  pathIncludes: [
    "apps/rynocrypto-site/**",
    "scripts/lib/x402-live-offer.mjs",
    "apps/x402-gateway/config/**",
    "package.json",
    "package-lock.json",
    "scripts/wrangler.mjs",
    ".node-version",
    ".github/workflows/deploy-rynocrypto-site.yml",
  ],
  deployNeedle: "npm run deploy -w @terrahash/rynocrypto-site -- --keep-vars",
  requireKeepVars: true,
  smokeNeedle: "smoke-rynocrypto-site-deploy.mjs",
});

const workerDeployGate = await readFile(
  new URL(
    "../scripts/check-worker-deployment-environment.mjs",
    import.meta.url,
  ),
  "utf8",
);
if (
  !workerDeployGate.includes('CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true"') ||
  !workerDeployGate.includes("assertEnvironmentProtection") ||
  !workerDeployGate.includes("assertDeployRefIsDefaultBranch") ||
  !workerDeployGate.includes("EXPECTED_WORKER_NAME") ||
  !workerDeployGate.includes("ALLOWED_DEPLOY_ENVIRONMENTS") ||
  !workerDeployGate.includes("FORBID_ROUTES")
) {
  throw new Error(
    "Path-filtered Worker deploy gate must remain fail-closed and Worker-scoped.",
  );
}

console.log(
  `Validated YAML and safety invariants for ${files.length} workflow(s).`,
);
