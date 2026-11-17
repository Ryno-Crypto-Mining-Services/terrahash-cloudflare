import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertEnvironmentProtection } from "./lib/deployment-environment.mjs";

const protectedBranchPolicy = {
  protected_branches: true,
  custom_branch_policies: false,
};

/** Documented GitHub Environments GET shape (required_reviewers rule). */
function environmentWithReviewers({ preventSelfReview }) {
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
    deployment_branch_policy: protectedBranchPolicy,
  };
}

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
});
