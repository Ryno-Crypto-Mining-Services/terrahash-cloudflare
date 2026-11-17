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

console.log(
  `Validated YAML and safety invariants for ${files.length} workflow(s).`,
);
