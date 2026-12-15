# Infrastructure boundary

Worker application configuration stays under `apps/*/wrangler.json`.

This directory also holds a **narrow, intentional** zone Configuration Rules
tree under [`configuration-rules/`](./configuration-rules/) so ENG-60-style
edge exceptions are reproducible and easy to roll back. That tree is not a
general Cloudflare account/zone inventory: DNS, Tunnel, Access, WAF managed
rulesets, and most zone settings remain owned elsewhere (see
`terrahash-terraform` / `terrahash-ansible` with maintainers).

| Path                                         | Ownership note                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `configuration-rules/mcp-gateway-token-bic/` | ENG-60 BIC exception for Keycloak token `POST` on `mcp-gateway.rynocrypto.com` only |
| `cloudflare/x402-root-redirect.json`         | Desired Single Redirect (x402 `/` → discovery). **File-only; not applied by CI.**   |

Rules for anything added here:

- Keep blast radius explicit (host + method + path).
- Ship `desired-state.json` + CI scope validation.
- Prefer deleting the exception ruleset for rollback; do not disable zone-wide
  Browser Integrity Check.
- Examples and Terraform must not create resources from `npm run check` /
  install / test / build.
