import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertEnvironmentProtection,
  customPoliciesAllowDefaultBranch,
  matchesDeploymentBranchPattern,
} from "./lib/deployment-environment.mjs";

const protectedBranchPolicy = {
  protected_branches: true,
  custom_branch_policies: false,
};

const selectedBranchPolicy = {
  protected_branches: false,
  custom_branch_policies: true,
};

/** Minimal Environment GET shape focused on deployment_branch_policy. */
function environmentWithBranchPolicy(deploymentBranchPolicy) {
  return {
    id: 1,
    name: "production",
    protection_rules: [],
    deployment_branch_policy: deploymentBranchPolicy,
  };
}

describe("matchesDeploymentBranchPattern", () => {
  it("matches exact branch names", () => {
    assert.equal(matchesDeploymentBranchPattern("main", "main"), true);
    assert.equal(matchesDeploymentBranchPattern("main", "master"), false);
  });

  it("matches fnmatch wildcards that do not cross /", () => {
    assert.equal(
      matchesDeploymentBranchPattern("release/v1", "release/*"),
      true,
    );
    assert.equal(
      matchesDeploymentBranchPattern("release/a/b", "release/*"),
      false,
    );
  });
});

describe("customPoliciesAllowDefaultBranch", () => {
  it("accepts an exact default-branch allow entry", () => {
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 1,
          branch_policies: [{ id: 1, name: "main", type: "branch" }],
        },
        "main",
      ),
      true,
    );
  });

  it("rejects empty allow lists and tag-only policies", () => {
    assert.equal(
      customPoliciesAllowDefaultBranch(
        { total_count: 0, branch_policies: [] },
        "main",
      ),
      false,
    );
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 1,
          branch_policies: [{ id: 1, name: "main", type: "tag" }],
        },
        "main",
      ),
      false,
    );
  });
});

describe("assertEnvironmentProtection", () => {
  it("accepts protected-branches-only without required reviewers", () => {
    assert.doesNotThrow(() =>
      assertEnvironmentProtection(
        environmentWithBranchPolicy(protectedBranchPolicy),
        "production",
      ),
    );
  });

  it("rejects unrestricted deployment_branch_policy (null / no restriction)", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithBranchPolicy(null),
          "production",
        ),
      /must not allow unrestricted deployments/,
    );
  });

  it("accepts selected-branch custom policies that include the default branch", () => {
    assert.doesNotThrow(() =>
      assertEnvironmentProtection(
        environmentWithBranchPolicy(selectedBranchPolicy),
        "production",
        {
          defaultBranch: "main",
          customBranchPolicies: {
            total_count: 1,
            branch_policies: [{ id: 1, name: "main", type: "branch" }],
          },
        },
      ),
    );
  });

  it("rejects selected-branch policies that omit the default branch", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithBranchPolicy(selectedBranchPolicy),
          "production",
          {
            defaultBranch: "main",
            customBranchPolicies: {
              total_count: 1,
              branch_policies: [{ id: 1, name: "develop", type: "branch" }],
            },
          },
        ),
      /selected-branch allow list must include the default branch \(main\)/,
    );
  });

  it("rejects selected-branch mode without a verified custom policy list", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithBranchPolicy(selectedBranchPolicy),
          "production",
          { defaultBranch: "main" },
        ),
      /selected-branch allow list must include the default branch \(main\)/,
    );
  });

  it("does not require required_reviewers or prevent_self_review", () => {
    assert.doesNotThrow(() =>
      assertEnvironmentProtection(
        {
          id: 1,
          name: "production",
          protection_rules: [],
          deployment_branch_policy: protectedBranchPolicy,
        },
        "production",
      ),
    );
  });
});
