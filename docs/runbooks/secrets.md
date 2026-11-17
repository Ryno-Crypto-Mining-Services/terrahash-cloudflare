# Secrets handling

- Local development currently needs no credentials. Keep any future local
  secrets in ignored `.dev.vars`; never commit that file. Optional S4/E7
  names: `ORIGIN_AUTH_SECRET`, `CF_ACCESS_CLIENT_ID`,
  `CF_ACCESS_CLIENT_SECRET` (Access service token — both or neither).
- For a separately approved deployment, set GitHub Environment secrets
  `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (wrangler reads both from
  the job env). Limit the Workers token to the target account and required
  deployment permissions. Do not use the global API key. Optional BWS
  verification is documented in
  [github-actions-bitwarden.md](../github-actions-bitwarden.md); do not gate
  deploy steps with `if: ${{ secrets.* }}` (invalidates the workflow file).
- When Access/WAF blocks unauthenticated Actions smoke, also set GitHub
  Environment secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`
  (Access service token — both or neither). `deploy.yml` passes them to
  `smoke-check.mjs` only; they are not Worker deploy credentials. Scope the
  Access Service Auth policy for that token to **`/healthz`** when possible
  so a stolen token cannot call other paths on `api.rynocrypto.com`.
- Smoke refuses non-`api.rynocrypto.com` `CLOUDFLARE_WORKER_URL` values and
  uses `fetch` `redirect: "error"` so CF-Access headers are not followed onto
  a 3xx Location host.
- Worker **runtime** secrets (`ORIGIN_AUTH_SECRET`, `CF_ACCESS_CLIENT_ID`,
  `CF_ACCESS_CLIENT_SECRET`) and live `ORIGIN_BASE_URL` stay in Cloudflare
  Dashboard / BWS — not git. Same names may also exist as GitHub Environment
  secrets for CI smoke; they are separate stores (Dashboard vs Actions).
- Account IDs and Worker names for the production public-edge script belong in
  reviewed Wrangler environment configuration (and may also be supplied via
  `CLOUDFLARE_ACCOUNT_ID`). URLs belong in the environment variable
  `CLOUDFLARE_WORKER_URL`.
- Never echo tokens, dump the environment, place credentials in shell
  arguments, or log request bodies/cookies/headers. Do not use CI logs to
  transport secret values.
- Rotate a token through Cloudflare's approved process if it is exposed; do not
  paste it into a public issue or request. No token is configured or inspected
  by this repository foundation.
