import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDeployRefIsDefaultBranch,
  assertEnvironmentProtection,
  customPoliciesAllowDefaultBranch,
  fetchAllDeploymentBranchPolicies,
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
  it("matches exact branch names only", () => {
    assert.equal(matchesDeploymentBranchPattern("main", "main"), true);
    assert.equal(matchesDeploymentBranchPattern("main", "master"), false);
  });

  it("rejects wildcards that previously matched main (Lead 1)", () => {
    assert.equal(matchesDeploymentBranchPattern("main", "*"), false);
    assert.equal(matchesDeploymentBranchPattern("main", "m*"), false);
    assert.equal(matchesDeploymentBranchPattern("main", "mai?"), false);
    assert.equal(
      matchesDeploymentBranchPattern("release/v1", "release/*"),
      false,
    );
  });
});

describe("customPoliciesAllowDefaultBranch", () => {
  it("accepts exactly one exact default-branch allow entry", () => {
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

  it("rejects wildcard branch patterns (Lead 1)", () => {
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 1,
          branch_policies: [{ id: 1, name: "*", type: "branch" }],
        },
        "main",
      ),
      false,
    );
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 1,
          branch_policies: [{ id: 1, name: "m*", type: "branch" }],
        },
        "main",
      ),
      false,
    );
  });

  it("rejects extra entries even when main is present (Lead 1)", () => {
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 2,
          branch_policies: [
            { id: 1, name: "main", type: "branch" },
            { id: 2, name: "*", type: "branch" },
          ],
        },
        "main",
      ),
      false,
    );
    assert.equal(
      customPoliciesAllowDefaultBranch(
        {
          total_count: 2,
          branch_policies: [
            { id: 1, name: "main", type: "branch" },
            { id: 2, name: "*", type: "tag" },
          ],
        },
        "main",
      ),
      false,
    );
  });
});

describe("fetchAllDeploymentBranchPolicies", () => {
  it("paginates until total_count is reached", async () => {
    const calls = [];
    async function get(path) {
      calls.push(path);
      if (path.includes("page=1")) {
        return {
          total_count: 2,
          branch_policies: [{ id: 1, name: "main", type: "branch" }],
        };
      }
      return {
        total_count: 2,
        branch_policies: [{ id: 2, name: "develop", type: "branch" }],
      };
    }
    const result = await fetchAllDeploymentBranchPolicies(
      get,
      "/repos/o/r/environments/production",
      { perPage: 1 },
    );
    assert.equal(result.branch_policies.length, 2);
    assert.equal(calls.length, 2);
    assert.match(calls[0], /page=1/);
    assert.match(calls[1], /page=2/);
  });

  it("fails closed when pagination ends before total_count", async () => {
    async function get() {
      return {
        total_count: 2,
        branch_policies: [{ id: 1, name: "main", type: "branch" }],
      };
    }
    await assert.rejects(
      () =>
        fetchAllDeploymentBranchPolicies(
          get,
          "/repos/o/r/environments/production",
          { perPage: 100 },
        ),
      /before total_count was reached/,
    );
  });
});

describe("assertDeployRefIsDefaultBranch", () => {
  it("accepts refs/heads/<default>", () => {
    assert.doesNotThrow(() =>
      assertDeployRefIsDefaultBranch({
        defaultBranch: "main",
        githubRef: "refs/heads/main",
        githubRefType: "branch",
      }),
    );
  });

  it("rejects a tag named main (Lead 2)", () => {
    assert.throws(
      () =>
        assertDeployRefIsDefaultBranch({
          defaultBranch: "main",
          githubRef: "refs/tags/main",
          githubRefName: "main",
          githubRefType: "tag",
        }),
      /refs\/heads\/main/,
    );
  });

  it("rejects missing GITHUB_REF even when REF_NAME matches", () => {
    assert.throws(
      () =>
        assertDeployRefIsDefaultBranch({
          defaultBranch: "main",
          githubRefName: "main",
          githubRefType: "branch",
        }),
      /GITHUB_REF is required/,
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

  it("accepts selected-branch custom policies with exact default branch only", () => {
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
      /exactly one branch entry equal to the default branch \(main\)/,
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
      /exactly one branch entry equal to the default branch \(main\)/,
    );
  });

  it("rejects wildcard selected-branch allow lists via assertEnvironmentProtection", () => {
    assert.throws(
      () =>
        assertEnvironmentProtection(
          environmentWithBranchPolicy(selectedBranchPolicy),
          "production",
          {
            defaultBranch: "main",
            customBranchPolicies: {
              total_count: 1,
              branch_policies: [{ id: 1, name: "*", type: "branch" }],
            },
          },
        ),
      /no wildcards or tags/,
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
