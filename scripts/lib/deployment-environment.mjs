/**
 * GitHub Environments GET returns `prevent_self_review` on the
 * `required_reviewers` protection rule — not as a top-level environment field
 * (OpenAPI: Environment.protection_rules[] required_reviewers variant).
 *
 * Branch policy accepts either:
 * - protected branches only (`protected_branches: true`), or
 * - Selected branches/tags with custom policies that allow the default branch
 *   (`custom_branch_policies: true` + non-empty allow list).
 * Null / unrestricted ("No restriction") is always rejected.
 */

/**
 * GitHub deployment branch patterns use Ruby File.fnmatch semantics where
 * wildcards do not match `/` (see REST docs for deployment-branch-policies).
 *
 * @param {string} branchName
 * @param {string} pattern
 * @returns {boolean}
 */
export function matchesDeploymentBranchPattern(branchName, pattern) {
  if (typeof branchName !== "string" || typeof pattern !== "string") {
    return false;
  }
  if (branchName.length === 0 || pattern.length === 0) {
    return false;
  }

  let regexSource = "^";
  for (const char of pattern) {
    if (char === "*") {
      regexSource += "[^/]*";
      continue;
    }
    if (char === "?") {
      regexSource += "[^/]";
      continue;
    }
    if (/[\\^$.|+()[\]{}]/.test(char)) {
      regexSource += `\\${char}`;
      continue;
    }
    regexSource += char;
  }
  regexSource += "$";
  return new RegExp(regexSource).test(branchName);
}

/**
 * @param {unknown} policiesResponse
 * @param {string} defaultBranch
 * @returns {boolean}
 */
export function customPoliciesAllowDefaultBranch(
  policiesResponse,
  defaultBranch,
) {
  if (
    policiesResponse === null ||
    typeof policiesResponse !== "object" ||
    typeof defaultBranch !== "string" ||
    defaultBranch.length === 0
  ) {
    return false;
  }

  const policies = Array.isArray(policiesResponse.branch_policies)
    ? policiesResponse.branch_policies
    : [];
  if (policies.length === 0) {
    return false;
  }

  return policies.some((policy) => {
    if (policy === null || typeof policy !== "object") {
      return false;
    }
    if (policy.type !== undefined && policy.type !== "branch") {
      return false;
    }
    return matchesDeploymentBranchPattern(defaultBranch, policy.name);
  });
}

/**
 * @param {unknown} environment
 * @param {string} environmentName
 * @param {{
 *   defaultBranch?: string,
 *   customBranchPolicies?: unknown,
 * }} [options]
 */
export function assertEnvironmentProtection(
  environment,
  environmentName,
  options = {},
) {
  if (environment === null || typeof environment !== "object") {
    throw new Error(
      `The ${environmentName} environment response is malformed.`,
    );
  }

  const rules = Array.isArray(environment.protection_rules)
    ? environment.protection_rules
    : [];
  const reviewerRule = rules.find(
    (rule) =>
      rule &&
      typeof rule === "object" &&
      rule.type === "required_reviewers" &&
      Array.isArray(rule.reviewers) &&
      rule.reviewers.length > 0,
  );
  if (!reviewerRule) {
    throw new Error(
      `The ${environmentName} environment has no verifiable required-reviewer rule.`,
    );
  }

  // Fail closed: missing or false both refuse deploy. Do not read a top-level
  // environment.prevent_self_review — GET responses nest it on this rule.
  if (reviewerRule.prevent_self_review !== true) {
    throw new Error(
      `The ${environmentName} environment must set prevent_self_review=true on its required_reviewers rule.`,
    );
  }

  const branchPolicy = environment.deployment_branch_policy;
  if (branchPolicy == null) {
    throw new Error(
      `The ${environmentName} environment must not allow unrestricted deployments (no restriction).`,
    );
  }
  if (typeof branchPolicy !== "object") {
    throw new Error(
      `The ${environmentName} environment deployment branch policy is malformed.`,
    );
  }

  if (
    branchPolicy.protected_branches === true &&
    branchPolicy.custom_branch_policies === false
  ) {
    return;
  }

  if (
    branchPolicy.protected_branches === false &&
    branchPolicy.custom_branch_policies === true
  ) {
    const defaultBranch = options.defaultBranch;
    if (typeof defaultBranch !== "string" || defaultBranch.length === 0) {
      throw new Error(
        `The ${environmentName} environment uses selected-branch policies; the repository default branch is required to verify them.`,
      );
    }
    if (
      !customPoliciesAllowDefaultBranch(
        options.customBranchPolicies,
        defaultBranch,
      )
    ) {
      throw new Error(
        `The ${environmentName} environment selected-branch allow list must include the default branch (${defaultBranch}).`,
      );
    }
    return;
  }

  throw new Error(
    `The ${environmentName} environment must use protected branches or selected branches that include the default branch.`,
  );
}
