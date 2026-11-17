/**
 * Environment protection for deploy preflight.
 *
 * Free GitHub orgs cannot use Environment Required reviewers / prevent_self_review,
 * so this gate does not require those rules.
 *
 * Branch policy accepts either:
 * - protected branches only (`protected_branches: true`), or
 * - Selected branches with **exactly one** branch allow entry equal to the
 *   repository default branch (no wildcards, no tag entries).
 * Null / unrestricted ("No restriction") is always rejected.
 */

/**
 * Exact name match only — wildcards like `*` / `m*` must not widen production.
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
  return branchName === pattern;
}

/**
 * Selected-branch allow lists must be exact and minimal.
 *
 * Requires exactly one `type: "branch"` entry whose name equals the default
 * branch. Any tag entry, wildcard, extra branch, or empty list fails closed.
 *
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
  if (policies.length !== 1) {
    return false;
  }

  const policy = policies[0];
  if (policy === null || typeof policy !== "object") {
    return false;
  }
  if (policy.type !== "branch") {
    return false;
  }
  if (typeof policy.name !== "string" || policy.name.length === 0) {
    return false;
  }
  if (/[*?]/.test(policy.name)) {
    return false;
  }
  return matchesDeploymentBranchPattern(defaultBranch, policy.name);
}

/**
 * Fetch every deployment-branch-policy page (GitHub paginates; a truncated
 * first page must not silently omit wildcards or tags).
 *
 * @param {(path: string) => Promise<unknown>} get
 * @param {string} environmentPath e.g. `/repos/o/r/environments/production`
 * @param {{ perPage?: number, maxPages?: number }} [options]
 * @returns {Promise<{ total_count: number, branch_policies: unknown[] }>}
 */
export async function fetchAllDeploymentBranchPolicies(
  get,
  environmentPath,
  options = {},
) {
  const perPage =
    typeof options.perPage === "number" && options.perPage > 0
      ? options.perPage
      : 100;
  const maxPages =
    typeof options.maxPages === "number" && options.maxPages > 0
      ? options.maxPages
      : 50;
  /** @type {unknown[]} */
  const all = [];
  let page = 1;
  let reportedTotal = null;

  while (page <= maxPages) {
    const response = await get(
      `${environmentPath}/deployment-branch-policies?per_page=${perPage}&page=${page}`,
    );
    if (response === null || typeof response !== "object") {
      throw new Error("deployment-branch-policies response is malformed.");
    }
    const batch = Array.isArray(response.branch_policies)
      ? response.branch_policies
      : [];
    if (typeof response.total_count === "number") {
      reportedTotal = response.total_count;
    }
    all.push(...batch);
    if (batch.length === 0) {
      break;
    }
    if (reportedTotal !== null && all.length >= reportedTotal) {
      break;
    }
    if (batch.length < perPage) {
      break;
    }
    page += 1;
  }

  if (page > maxPages) {
    throw new Error(
      "deployment-branch-policies pagination exceeded the fail-closed page limit.",
    );
  }
  if (reportedTotal !== null && all.length < reportedTotal) {
    throw new Error(
      "deployment-branch-policies pagination ended before total_count was reached.",
    );
  }

  return { total_count: all.length, branch_policies: all };
}

/**
 * Deploy must run from the default branch head ref, not a same-named tag.
 *
 * @param {{
 *   defaultBranch: string,
 *   githubRef?: string,
 *   githubRefName?: string,
 *   githubRefType?: string,
 * }} input
 */
export function assertDeployRefIsDefaultBranch(input) {
  const defaultBranch = input.defaultBranch;
  if (typeof defaultBranch !== "string" || defaultBranch.length === 0) {
    throw new Error("Repository default branch is unavailable.");
  }
  const expectedRef = `refs/heads/${defaultBranch}`;
  const githubRef = input.githubRef;
  const githubRefType = input.githubRefType;

  if (typeof githubRef === "string" && githubRef.length > 0) {
    if (githubRef !== expectedRef) {
      throw new Error(
        `Deployments are restricted to ${expectedRef} (got ${githubRef}).`,
      );
    }
    if (
      typeof githubRefType === "string" &&
      githubRefType.length > 0 &&
      githubRefType !== "branch"
    ) {
      throw new Error(
        `Deployments require GITHUB_REF_TYPE=branch (got ${githubRefType}).`,
      );
    }
    return;
  }

  // Fail closed if the full ref is missing — REF_NAME alone confuses tags.
  throw new Error(
    "GITHUB_REF is required so tag refs cannot impersonate the default branch name.",
  );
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
        `The ${environmentName} environment selected-branch allow list must contain exactly one branch entry equal to the default branch (${defaultBranch}), with no wildcards or tags.`,
      );
    }
    return;
  }

  throw new Error(
    `The ${environmentName} environment must use protected branches or selected branches that include the default branch.`,
  );
}
