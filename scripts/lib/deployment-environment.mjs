/**
 * GitHub Environments GET returns `prevent_self_review` on the
 * `required_reviewers` protection rule — not as a top-level environment field
 * (OpenAPI: Environment.protection_rules[] required_reviewers variant).
 */

/**
 * @param {unknown} environment
 * @param {string} environmentName
 */
export function assertEnvironmentProtection(environment, environmentName) {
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
  if (
    branchPolicy?.protected_branches !== true ||
    branchPolicy?.custom_branch_policies !== false
  ) {
    throw new Error(
      `The ${environmentName} environment must be restricted to protected branches.`,
    );
  }
}
