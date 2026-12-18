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
  fork PR code with `security-events: write`. Analysis remains blocking; SARIF
  upload is best-effort (`continue-on-error`) because private Free org repos
  may lack GitHub Advanced Security / code scanning and otherwise fail upload
  after a successful analyze. Determine actual check-run names after workflows
  execute. These controls are recommendations, not confirmed settings.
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

Pre-create separate `staging` and `production` environments for the edge
gateway (`deploy.yml`). Also pre-create the dedicated path-filtered Worker
environments below (preferred), or deliberately reuse `production` for those
workflows after updating their `environment:` key. Do not rely on the workflow
to create environments: a referenced missing environment may be created
without protections. Before enabling the repository variable, configure and
verify:

- Environment Required reviewers / prevent self-review are **not** required by
  preflight (unavailable on Free GitHub orgs). Optional if the plan supports
  them; they are not checked by the deploy gate.
- Environment deployment branch policy restricted — either protected branches
  only, or Selected branches with **exactly one** branch allow entry equal to
  the repository default branch (`main`). No wildcards (`*`, `m*`), no tag
  entries, no extra branches. "No restriction" / empty allow-all is not
  accepted. Org Free plans that cannot enforce classic branch protection
  ("Not enforced") should use Selected branches → `main` only.
- Production should allow only the default branch via one of those restricted
  modes; this template also restricts staging to it.
- Environment secrets for production deploy: `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID` (wrangler reads both from the job env). Use an
  account/Worker scoped token with only the permissions required to deploy
  this one Worker; do not use a global API key. Verify exact scopes against
  current Cloudflare authorization documentation and the intended deployment
  command.
- Optional Bitwarden Secrets Manager remains documented in
  [github-actions-bitwarden.md](github-actions-bitwarden.md) and verified by
  `verify-bitwarden-secrets.yml`. Do not reintroduce `if: ${{ secrets.* }}` on
  deploy steps — that invalidates the workflow file.
- Environment variable `CLOUDFLARE_WORKER_URL` exactly
  `https://api.rynocrypto.com` (smoke/preflight hostname pin)
  used only for the post-deploy health smoke check on `deploy.yml`.
- Production Wrangler env is already aligned to live Worker
  `terrahash-edge-gateway-public-staging` (account id matches the x402 Worker).
  Staging may still use `REPLACE_WITH_...` / `setup-required-...` until
  separately configured. Do not put credentials in Wrangler config.
- Runtime Worker secrets and live `ORIGIN_BASE_URL` stay in Cloudflare
  Dashboard / BWS. Production omits `ORIGIN_BASE_URL` from wrangler vars and
  sets top-level `keep_vars: true` so deploy does not wipe Dashboard bindings.

### Path-filtered Worker deploy environments (Elvis)

Three additional workflows deploy on path-filtered pushes to `main` plus
`workflow_dispatch`. Leave `.github/workflows/deploy.yml` (edge gateway)
untouched. Each uses a distinct concurrency group and
`check-worker-deployment-environment.mjs`.

| Workflow                     | Live Worker                                                 | Preferred GitHub Environment | Public smoke                           |
| ---------------------------- | ----------------------------------------------------------- | ---------------------------- | -------------------------------------- |
| `deploy-x402-gateway.yml`    | `terrahash-x402-gateway-production` (`x402.rynocrypto.com`) | `production-x402-gateway`    | unpaid `/healthz` + `tools/call` → 402 |
| `deploy-x402-discovery.yml`  | `terrahash-x402-discovery` (`discovery.rynocrypto.com`)     | `production-x402-discovery`  | `smoke:post-deploy discovery`          |
| `deploy-rynocrypto-site.yml` | `rynocrypto-site`                                           | `production-rynocrypto-site` | apex, www, `/robots.txt` → 200         |

**Split-environment option (recommended for x402):** create dedicated
Environments so the payment gateway can use a Cloudflare API token scoped
only to `terrahash-x402-gateway-production`, while public marketing /
discovery sites use a separate token. Put `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` on each Environment (names only; never paste values
into git or chat).

**Reuse option:** the gate scripts also allow GitHub Environment `production`
when listed in `ALLOWED_DEPLOY_ENVIRONMENTS`. To reuse the shared edge
`production` Environment instead of a dedicated one, change that workflow's
`environment:` / `DEPLOY_ENVIRONMENT` to `production` in a reviewed PR and
keep the same repository kill-switch
`CLOUDFLARE_DEPLOYMENTS_ENABLED=true`. Prefer dedicated Environments unless
Elvis explicitly chooses reuse.

x402 gateway deploy **must** pass `--env production` (omitting it targets
`terrahash-x402-gateway-local`). All three path-filtered Worker deploy
workflows **must** pass `--keep-vars` on `wrangler deploy` so existing
Dashboard / runtime vars are not wiped. Do **not** add `routes` to
`apps/rynocrypto-site/wrangler.json` (`rynocrypto.com/*` /
`www.rynocrypto.com/*` stay API-managed; SEO paths stay on
`seo-geo-optimizer`).

The workflow checks the repository activation variable
`CLOUDFLARE_DEPLOYMENTS_ENABLED` is exactly `true`, and reads the GitHub
environment to verify a restricted deployment branch policy before Cloudflare
credentials are passed to Wrangler. Accepted branch policies:
protected-branches-only, **or** `custom_branch_policies` with exactly one
Selected-branches entry `type=branch` named the default branch (verified via
paginated deployment-branch-policies API; wildcards/tags/extra entries fail
closed). Preflight also requires `GITHUB_REF=refs/heads/<default>` so a tag
named `main` cannot pass. Triggers are `workflow_dispatch` and **push to
`main`** (production). Preflight does **not** require Environment Required
reviewers or `prevent_self_review` (unavailable on Free orgs). Preflight
refuses placeholder Worker names;
production is approved via the live public-edge script name with
Dashboard-managed `api.rynocrypto.com` (no in-repo routes). Staging templates
intentionally have no endpoint until reviewed. The API read uses the workflow
`GITHUB_TOKEN` with `actions: read`. Any unavailable/insufficient API
permission fails closed. Recheck the currently documented API version and
permissions before enabling. Preflight does **not** itself enforce classic
`main` branch protection — on org Free where that setting is "Not enforced",
Selected branches/tags → `main` is the supported Environment gate; PR review
rules on `main` remain a separate maintainer choice.

## Explicit activation checklist for Elvis

Do not activate CD until Elvis/maintainers explicitly approve each item:

1. Verify the default branch and decide branch rules.
2. Confirm environment branch protections (Selected branches → default branch
   when classic protected-branch Environment policy is unavailable).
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

Required variable: `CLOUDFLARE_DEPLOYMENTS_ENABLED` (repository variable;
shared kill-switch for edge `deploy.yml` and the three path-filtered Worker
workflows).
Required environment secrets (on each deploy Environment Elvis enables):
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
When Access/WAF blocks Actions smoke on the edge workflow: also
`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` (Access service token;
both or neither).
Required environment variable for edge `deploy.yml` only:
`CLOUDFLARE_WORKER_URL`. Optional BWS verification uses repository/org secret
`HCP_BWS_ACCESS_TOKEN` (see
[github-actions-bitwarden.md](github-actions-bitwarden.md)). No value is
included here. First production ship steps (including `workflow_dispatch`) are
in [runbooks/deployment.md](runbooks/deployment.md).

Elvis checklist for the three path-filtered Workers:

1. Pre-create `production-x402-gateway`, `production-x402-discovery`, and
   `production-rynocrypto-site` (or choose the reuse-`production` option
   above).
2. On each Environment: Selected branches → exact `main` (or protected
   branches only), plus secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` (prefer a payment-gateway-scoped token on
   `production-x402-gateway`).
3. Leave `CLOUDFLARE_DEPLOYMENTS_ENABLED` unset/false until those Environments
   and token scopes are verified; set it to exactly `true` only when Elvis
   approves live deploys.
4. First ship each Worker via Actions → the matching workflow →
   `workflow_dispatch` on `main` (still gated). Do not run `wrangler deploy`
   without `--dry-run` from agents.

## Copilot and operational controls

Enable the relevant Copilot customization/agent-skills features per each
client's current support matrix. Prompt files are not supported universally.
`AGENTS.md` is the manual fallback. Repository settings, rulesets, Actions
permissions, environment protection, secret scanning, and CODEOWNERS require
maintainer decisions outside this repository.

Ordinary CI/config validation is local/repository-side. Reviewer gates,
branch policy, token scope, Cloudflare account access, URL reachability,
pricing, and deployment are account-side and remain unverified.
