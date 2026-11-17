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

/** Documented GitHub Environments GET shape (required_reviewers rule). */
function environmentWithReviewers({
  preventSelfReview,
  deploymentBranchPolicy = protectedBranchPolicy,
}) {
  const rule = {
    id: 3755,
    node_id: "MDQ6R2F0ZTM3NTU=",
    type: "required_reviewers",
    reviewers: [{ type: "User", reviewer: { login: "elvis" } }],
  };
  if (preventSelfReview !== undefined) {
    rule.prevent_self_review = preventSelfReview;
  }
  return {
    id: 1,
    name: "production",
    protection_rules: [rule],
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
  it("throws when required_reviewers has prevent_self_review:false (documented nesting)", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithReviewers({ preventSelfReview: false }),
          "production",
        ),
      /prevent_self_review=true on its required_reviewers rule/,
    );
  });

  it("throws when prevent_self_review key is missing on the reviewer rule", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithReviewers({ preventSelfReview: undefined }),
          "production",
        ),
      /prevent_self_review=true on its required_reviewers rule/,
    );
  });

  it("does not treat a top-level prevent_self_review as sufficient when the rule omits it", () => {
    const environment = environmentWithReviewers({
      preventSelfReview: undefined,
    });
    environment.prevent_self_review = true;
    assert.throws(
      () => assertEnvironmentProtection(environment, "production"),
      /prevent_self_review=true on its required_reviewers rule/,
    );
  });

  it("accepts required_reviewers.prevent_self_review === true with protected branches", () => {
    assert.doesNotThrow(() =>
      assertEnvironmentProtection(
        environmentWithReviewers({ preventSelfReview: true }),
        "production",
      ),
    );
  });

  it("still requires a non-empty required_reviewers rule", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          {
            protection_rules: [],
            deployment_branch_policy: protectedBranchPolicy,
            prevent_self_review: true,
          },
          "production",
        ),
      /no verifiable required-reviewer rule/,
    );
  });

  it("rejects unrestricted deployment_branch_policy (null / no restriction)", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithReviewers({
            preventSelfReview: true,
            deploymentBranchPolicy: null,
          }),
          "production",
        ),
      /must not allow unrestricted deployments/,
    );
  });

  it("accepts selected-branch custom policies that include the default branch", () => {
    assert.doesNotThrow(() =>
      assertEnvironmentProtection(
        environmentWithReviewers({
          preventSelfReview: true,
          deploymentBranchPolicy: selectedBranchPolicy,
        }),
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
          environmentWithReviewers({
            preventSelfReview: true,
            deploymentBranchPolicy: selectedBranchPolicy,
          }),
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
          environmentWithReviewers({
            preventSelfReview: true,
            deploymentBranchPolicy: selectedBranchPolicy,
          }),
          "production",
          { defaultBranch: "main" },
        ),
      /selected-branch allow list must include the default branch \(main\)/,
    );
  });
});
