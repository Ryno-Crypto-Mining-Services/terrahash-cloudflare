# GitHub repository setup decisions

This document describes manual setup requirements, not verified enabled
settings. No repository settings were changed.

## Branch, Actions, and review

- GitHub repository metadata reports `main` as default. Confirm before merging;
  the shallow local checkout did not include that branch.
- Configure a ruleset/branch protection on `main`: require pull requests,
  require the stable CI `validate` and Secret Scan jobs on pull requests;
  require Dependency Review only after enabling and validating the workflow's
  repository variable; dismiss stale approvals and require appropriate reviews.
  CodeQL is limited to pushes on `main` and its schedule so it never executes
  fork PR code with `security-events: write`. Determine actual check-run names
  after workflows execute. These controls are recommendations, not confirmed
  settings.
- Restrict Actions to approved actions where practical. The checked-in
  workflows use full-SHA action references. Keep fork pull requests
  unprivileged; CI uses `pull_request`, read-only content permissions, no
  secrets, and no deployment. Do not introduce `pull_request_target`.
- Do not add `CODEOWNERS` until maintainers verify valid usernames/teams and
  repository access.
- The Secret Scan workflow uses pinned TruffleHog OSS and `--no-verification`:
  it does not call provider APIs to test candidate credentials. The GitHub
  Action prints detector/location warnings rather than candidate values and
  has no credentials in its job. Its pinned action source and CLI image still
  execute as third-party code in GitHub Actions; this repository did not run
  that workflow. Gitleaks Action was not selected because its current
  organization usage requires a separately obtained license and sends license
  validation data to a third party.
- GitHub Secret Scanning and push protection availability/enabled state were
  not verified. These repository/plan controls cannot be enabled by these
  files; do not claim they are active.
- The Dependency Review workflow is skipped unless the repository variable
  `DEPENDENCY_REVIEW_ENABLED` is exactly `true`. The action requires Dependency
  Graph and supported GitHub Advanced Security features; enabling the variable
  before confirming those capabilities causes the action to fail.

## Deployment environments (must be created manually)

Pre-create separate `staging` and `production` environments. Do not rely on the
workflow to create them: a referenced missing environment may be created
without protections. Before enabling the repository variable, configure and
verify:

- Required reviewers on each environment; prevent self-review/bypass where the
  repository/plan offers it.
- Environment deployment branch policy restricted to protected branches.
- Production should allow only the protected default branch; this template also
  restricts staging to it.
- Bitwarden Secrets Manager for deploy tokens (preferred): set repository/org
  secret `HCP_BWS_ACCESS_TOKEN`, and put the Workers-scoped token in BWS as
  `GHA_CLOUDFLARE_API_TOKEN` (see [github-actions-bitwarden.md](github-actions-bitwarden.md)).
  Legacy environment-specific `CLOUDFLARE_API_TOKEN` remains a migration
  fallback. Use an account/Worker scoped token with only the permissions
  required to deploy this one Worker; do not use a global API key. Verify
  exact scopes against current Cloudflare authorization documentation and the
  intended deployment command.
- Environment variable `CLOUDFLARE_WORKER_URL`, an approved HTTPS Worker URL
  used only for the post-deploy health smoke check.
- Update that environment's Wrangler `account_id` and Worker `name` from their
  `REPLACE_WITH_...` / `setup-required-...` placeholders in a reviewed commit.
  Do not put credentials in Wrangler config.

The workflow checks the repository activation variable
`CLOUDFLARE_DEPLOYMENTS_ENABLED` is exactly `true`, and reads the GitHub
environment to verify required reviewers and protected-branch restrictions
before Cloudflare credentials are passed to Wrangler. Preflight requires
`prevent_self_review === true` on the **`required_reviewers` protection rule**
(GitHub nests it there on Environments GET — not as a top-level environment
field). Missing or `false` fails closed so the same account cannot merge to
`main` and self-approve production. Its preflight also refuses to proceed
until the selected Wrangler environment has an explicitly configured Worker
endpoint (`workers_dev` or a route); the checked-in templates intentionally
have none. Selecting and configuring such an endpoint is a separate reviewed
decision. The API read uses the workflow `GITHUB_TOKEN` with `actions: read`.
Any unavailable/insufficient API permission fails closed. Recheck the
currently documented API version and permissions before enabling. Preflight
does **not** itself enforce `main` branch protection — Elvis must configure
required PR reviews on `main` separately.

## Explicit activation checklist for Elvis

Do not activate CD until Elvis/maintainers explicitly approve each item:

1. Verify the default branch and decide reviewers and branch rules.
2. Confirm private-repository plan support for required reviewers, bypass
   restrictions, and environment branch protections.
3. Pre-create both environments and independently verify their settings.
4. Choose staging and production Worker names, account, and smoke-check URLs;
   review exact Worker-only token scopes and cost.
5. Update placeholders through a reviewed change; never copy token values into
   the repository or chat.
6. Confirm environment secrets/variables by name, verify the CD workflow's
   exact-ref validation and protections, and conduct a separately approved
   staging deployment.
7. Enable the repository variable `CLOUDFLARE_DEPLOYMENTS_ENABLED=true` only
   after the preceding gates and rollback owner are approved.

Required variable: `CLOUDFLARE_DEPLOYMENTS_ENABLED` (repository variable).
Required for BWS path: repository/org secret `HCP_BWS_ACCESS_TOKEN` plus BWS
secret `GHA_CLOUDFLARE_API_TOKEN`. Migration fallback environment secret:
`CLOUDFLARE_API_TOKEN`. Required environment variable: `CLOUDFLARE_WORKER_URL`.
No value is included here.

## Copilot and operational controls

Enable the relevant Copilot customization/agent-skills features per each
client's current support matrix. Prompt files are not supported universally.
`AGENTS.md` is the manual fallback. Repository settings, rulesets, Actions
permissions, environment protection, secret scanning, and CODEOWNERS require
maintainer decisions outside this repository.

Ordinary CI/config validation is local/repository-side. Reviewer gates,
branch policy, token scope, Cloudflare account access, URL reachability,
pricing, and deployment are account-side and remain unverified.
