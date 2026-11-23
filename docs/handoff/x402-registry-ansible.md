# Handoff: Ansible / Keycloak / Tunnel (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
**Do not apply** from this handoff alone — Elvis approval required for IaC,
Tunnel, DNS, Keycloak client creation.

## Keycloak IaC proposal (proposed)

Register two confidential clients in realm bindings (not hardcoded hosts):

| Client              | Grant                | Auth                                      |
| ------------------- | -------------------- | ----------------------------------------- |
| `x402-worker-mcp`   | `client_credentials` | prefer `private_key_jwt`; secret fallback |
| `x402-worker-agent` | `client_credentials` | prefer `private_key_jwt`; secret fallback |

Assign **only** path-scoped `mcp-servers-restricted/<slug>` scopes from
`apps/x402-gateway/config/scopes.yml` (generated from fixtures). Never
unrestricted / admin / registration scopes.

Document service-account group → registry mapping after a redacted token
sample exists (currently **UNVERIFIED** offline).

## cloudflared / NetPol / token route (open)

- Confirm Worker→registry path: public `mcp-gateway.rynocrypto.com` token URL
  vs private Tunnel hostname for M2M only (ADR conflict e options).
- App-ingress NetPol already contemplates cloudflared → registry :8080;
  verify port/path for gateway MCP proxy Workers will call.
- Do **not** widen NetPol beyond documented peers without AppSec review.

## Direct hostname close (open — Elvis)

Decide which of `mcp.` / `a2a.` / `insights.` / `mcp-gateway.` remain
operator/free vs must terminate on `terrahash-x402.*` paid session routes
(ADR conflict a).
