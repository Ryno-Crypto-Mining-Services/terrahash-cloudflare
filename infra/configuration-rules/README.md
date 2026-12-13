# Zone configuration rules (narrow exceptions)

This tree holds **zone Configuration Rules** that must stay reproducible and
easy to roll back. It is intentionally separate from Worker `wrangler.json`
config.

| Path                     | Purpose                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `mcp-gateway-token-bic/` | ENG-60: BIC off **only** for Keycloak token `POST` on `mcp-gateway.rynocrypto.com` |

## Rules

1. Keep expressions host + method + path specific. No zone-wide BIC disable.
2. `desired-state.json` is the CI-checked contract. Terraform mirrors it.
3. Do not add WAF custom rules, security level changes, or other hosts here
   without a new approved packet.
4. CI validates intent only (`npm run validate:configuration-rules`). Terraform
   plan/apply/destroy needs an approved API token and is **not** run by CI.

## Rollback (ENG-60)

Preferred: delete the single `http_config_settings` ruleset (or its only rule).
Zone-level Browser Integrity Check remains enabled for everything else.

See [`mcp-gateway-token-bic/desired-state.json`](./mcp-gateway-token-bic/desired-state.json)
and [`../../docs/runbooks/mcp-gateway-token-bic.md`](../../docs/runbooks/mcp-gateway-token-bic.md).
