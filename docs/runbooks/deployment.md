# Approved deployment procedure

This is a disabled-by-default procedure. Creating the workflow does not
authorize a run, and the workflow fails closed until setup and approval
requirements in `docs/github-setup.md` are complete.

## What CI deploys

| GitHub Environment | Wrangler `--env` | Worker script name                         |
| ------------------ | ---------------- | ------------------------------------------ |
| `production`       | `production`     | `terrahash-edge-gateway-public-staging`    |
| `staging`          | `staging`        | still `setup-required-…` (not go-live yet) |

Production targets the **existing** public edge Worker already bound to
`api.rynocrypto.com`. Custom domain / routes stay Dashboard-managed; Wrangler
does not declare `routes` for production.

## Preserve Dashboard vars and secrets

- Top-level `keep_vars: true` so Dashboard-only vars are not deleted on deploy.
- Production wrangler vars **omit** `ORIGIN_BASE_URL` so an empty git value
  cannot overwrite the live origin URL.
- Runtime secrets (`ORIGIN_AUTH_SECRET`, `CF_ACCESS_CLIENT_ID`,
  `CF_ACCESS_CLIENT_SECRET`) stay in Cloudflare Dashboard / BWS — never git.
- Wrangler never deletes Worker secrets unless `wrangler secret delete` is run.

## Triggers

1. **Push to `main`** → deploys GitHub Environment `production` (public edge
   Worker), still gated by `CLOUDFLARE_DEPLOYMENTS_ENABLED` and
   `check-deployment-environment.mjs`.
2. **`workflow_dispatch`** → choose `staging` or `production` manually.

Both paths require the fail-closed gate: activation variable, deploy only from
`GITHUB_REF=refs/heads/<default>` (not a same-named tag), and a restricted
deployment branch policy — either protected-branches-only **or** Selected
branches with exactly one branch allow entry equal to the default branch
(`main`; no wildcards or tags). "No restriction" is rejected. Environment
Required reviewers / `prevent_self_review` are **not** required (unavailable
on Free GitHub orgs).

## Operator steps (Elvis) — first production ship of #19 code

Do **not** paste secret values into chat or git.

1. Confirm GitHub Environment **`production`** secrets exist (names only):
   - `CLOUDFLARE_API_TOKEN` (Workers deploy scope; used directly by
     `deploy.yml` — not gated behind BWS `if: secrets.*`)
   - `CLOUDFLARE_ACCOUNT_ID` (same account as the live Worker; wrangler also
     reads this env var)
   - `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (Access **service
     token** for CI smoke when Access/WAF returns 403 to Actions; both or
     neither — `smoke-check.mjs` sends `CF-Access-Client-Id` /
     `CF-Access-Client-Secret` only when both are set). Prefer scoping that
     service token’s Access policy to **`/healthz` only** (not the whole
     hostname).
2. Confirm Environment **variable** `CLOUDFLARE_WORKER_URL` is exactly
   `https://api.rynocrypto.com` (hostname pinned in smoke + preflight; no
   other hosts).
3. Confirm Environment deployment branch policy restricted to protected
   branches **or** Selected branches with exactly one entry: branch `main`.
   Do not add wildcards, tags, or extra branches. Do not use "No restriction".
   "Protected branches only" with **zero** classic branch-protection rules
   fails the preflight gate — use Selected → exact `main` instead when
   classic protection is unavailable. Required reviewers are optional and
   not checked by preflight on Free orgs.
4. Set repository variable `CLOUDFLARE_DEPLOYMENTS_ENABLED` to exactly `true`
   (**Settings → Secrets and variables → Actions → Variables**). Leave it
   unset/false until the above are verified — the workflow fails closed.
5. Run the first deploy:
   - **Actions → Deploy Cloudflare Worker → Run workflow**
   - Branch: `main`
   - Environment: `production`
6. After success, later merges to `main` auto-run the same production path
   (still gated by activation + branch policy). Optional: keep using
   `workflow_dispatch` for deliberate re-ships.
7. Smoke: `GET https://api.rynocrypto.com/healthz` and confirm Dashboard
   Production still shows the existing `ORIGIN_*` / `CF_ACCESS_*` bindings.

If the activation variable or protection rules block the run, fix those GitHub
settings and re-run `workflow_dispatch`; do not bypass the gate in workflow
YAML.

## Checklist (every deploy)

1. Confirm a separately approved staging or production deployment and the
   target exact commit. Production and this template's staging deployment are
   limited to the verified default branch.
2. Verify pre-created deployment branch policy (protected branches or Selected
   branches including `main`), activation variable, environment secrets
   (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and Access service-token
   `CF_ACCESS_*` when smoke needs them), Worker name/account ID, and
   configured `CLOUDFLARE_WORKER_URL`.
3. Dispatch **Deploy Cloudflare Worker** (or push to `main` for production).
4. The workflow re-checks activation/protection and reruns the lockfile-based
   CI checks on the selected commit before passing the scoped token to Wrangler.
   It deploys only the configured Worker, then checks only its configured
   `/healthz` URL (with Access service-token headers when the Environment
   secrets are set). It does not change DNS/WAF/Access/Tunnel or stateful
   services. If smoke still returns 403, confirm Access has a **Service Auth**
   policy that includes that service token for the app hostname (or `/healthz`);
   Bypass alone is often not enough for GitHub Actions egress.
5. Review the Actions summary and Cloudflare's deployment/version history.
   The workflow records commit, environment, and job result; this template does
   not reliably capture a Cloudflare version identifier. Failure is explicit.

Do not manually enter arbitrary URLs or account identifiers. The URL is
environment configuration, not a workflow input. No deployment has been run or
tested by this documentation change; confirm current Wrangler CLI behavior and
Cloudflare token scopes before enabling this template.
