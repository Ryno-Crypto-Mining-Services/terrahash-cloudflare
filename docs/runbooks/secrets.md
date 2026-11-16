# Secrets handling

- Local development currently needs no credentials. Keep any future local
  secrets in ignored `.dev.vars`; never commit that file. Optional S4/E7
  names: `ORIGIN_AUTH_SECRET`, `CF_ACCESS_CLIENT_ID`,
  `CF_ACCESS_CLIENT_SECRET` (Access service token — both or neither).
- For a separately approved deployment, prefer Bitwarden Secrets Manager via
  `bitwarden/sm-action` (see [github-actions-bitwarden.md](../github-actions-bitwarden.md)).
  Org/repo GitHub secret: `HCP_BWS_ACCESS_TOKEN`. BWS key
  `GHA_CLOUDFLARE_API_TOKEN` injects `CLOUDFLARE_API_TOKEN` at job time.
  Legacy per-environment GitHub secrets `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID` remain a migration path (wrangler reads
  `CLOUDFLARE_ACCOUNT_ID` from the job env). Limit the Workers token to the
  target account and required deployment permissions. Do not use the global
  API key.
- Worker **runtime** secrets (`ORIGIN_AUTH_SECRET`, `CF_ACCESS_CLIENT_ID`,
  `CF_ACCESS_CLIENT_SECRET`) and live `ORIGIN_BASE_URL` stay in Cloudflare
  Dashboard / BWS — not git and not GitHub Actions deploy secrets.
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
