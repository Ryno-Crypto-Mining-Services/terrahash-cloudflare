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
  Object.keys(deploy.value.on ?? {}).some(
    (event) => event !== "workflow_dispatch",
  ) ||
  !deploy.source.includes("CLOUDFLARE_DEPLOYMENTS_ENABLED") ||
  !deploy.source.includes("check-deployment-environment.mjs") ||
  !deploy.source.includes("npm run deploy") ||
  !preflightJob?.steps?.some((step) =>
    step.run?.includes("check-deployment-environment.mjs"),
  ) ||
  preflightJob.steps.some(
    (step) => step.env?.CLOUDFLARE_API_TOKEN !== undefined,
  ) ||
  !deployJob?.needs?.includes("preflight") ||
  deployJob?.environment !== "${{ inputs.environment }}" ||
  !tokenStep ||
  stepNames.indexOf("Validate the exact deployment commit") >=
    stepNames.indexOf(tokenStep.name) ||
  stepNames.indexOf("Re-verify activation and environment protection") >=
    stepNames.indexOf(tokenStep.name) ||
  deployJob.steps.some((step) => step["continue-on-error"] === true)
) {
  throw new Error(
    "CD must be manual-only, disabled by default, and protection-checked.",
  );
}
if (
  (deploy.source.match(/secrets\.CLOUDFLARE_API_TOKEN/g) ?? []).length !== 1 ||
  !deploy.source.includes("bitwarden/sm-action@") ||
  !deploy.source.includes("secrets.HCP_BWS_ACCESS_TOKEN") ||
  !environmentCheck.includes('CLOUDFLARE_DEPLOYMENTS_ENABLED !== "true"') ||
  !environmentCheck.includes("repository.default_branch") ||
  !environmentCheck.includes("assertEnvironmentProtection") ||
  !environmentCheck.includes("!hasConfiguredEndpoint") ||
  !environmentProtection.includes('rule.type === "required_reviewers"') ||
  !environmentProtection.includes(
    "reviewerRule.prevent_self_review !== true",
  ) ||
  !environmentProtection.includes("branchPolicy?.protected_branches !== true")
) {
  throw new Error(
    "CD must fail closed before Cloudflare credentials are used.",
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
