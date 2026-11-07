# Approved deployment procedure

This is a disabled-by-default procedure. Creating the workflow does not
authorize a run, and the workflow fails closed until setup and approval
requirements in `docs/github-setup.md` are complete.

1. Confirm a separately approved staging or production deployment and the
   target exact commit. Production and this template's staging deployment are
   limited to the verified default branch.
2. Verify pre-created environment reviewers and protected-branch rules,
   activation variable, environment secret, Worker name/account ID, and
   configured `CLOUDFLARE_WORKER_URL`.
3. Manually dispatch **Deploy Cloudflare Worker**, select the intended
   environment, and allow its GitHub environment reviewer gate to operate.
4. The workflow re-checks activation/protection and reruns the lockfile-based
   CI checks on the selected commit before passing the scoped token to Wrangler.
   It deploys only the configured Worker, then checks only its configured
   `/healthz` URL. It does not change DNS/WAF/Access/Tunnel or stateful services.
5. Review the Actions summary and Cloudflare's deployment/version history.
   The workflow records commit, environment, and job result; this template does
   not reliably capture a Cloudflare version identifier. Failure is explicit.

Do not manually enter arbitrary URLs or account identifiers. The URL is
environment configuration, not a workflow input. No deployment has been run or
tested; confirm current Wrangler CLI behavior and Cloudflare token scopes before
enabling this template.
