# Plan: x402 Keycloak machine clients + Workers token path

**Status:** Plan accepted on main via #52; TA-283 mutate **prep** follows  
**Date:** 2026-11-23 (prep update 2026-11-24)  
**ADR:** [`../adr/ADR-x402-registry-gateway-mvp.md`](../adr/ADR-x402-registry-gateway-mvp.md) (conflict **e**)  
**Handoff:** [`../handoff/x402-registry-ansible.md`](../handoff/x402-registry-ansible.md)  
**S1 seed:** [`../handoff/x402-keycloak-s1-seed.yaml`](../handoff/x402-keycloak-s1-seed.yaml)  
**Ansible PR shape:** [`x402-keycloak-s1-ansible-pr-shape.md`](./x402-keycloak-s1-ansible-pr-shape.md)

Full Elvis-facing plan + mutate checklist also live in the Project store:

- `docs/x402-keycloak-clients-token-path.md` (TA-280)
- `docs/x402-keycloak-clients-mutate-prep.md` (TA-283)

## Recommendation (locked default for TA-283)

1. **Clients:** confidential `x402-worker-mcp` / `x402-worker-agent`;
   `client_credentials` only; prefer `private_key_jwt`; scopes from
   `apps/x402-gateway/config/scopes.yml` only (never unrestricted / admin /
   registration). Do **not** reuse `mcp-gateway-m2m` or `mcp-gateway-web`.
2. **Scope model:** **S1** — path scopes `mcp-servers-restricted/<slug>` +
   registry Mongo/custom_scopes; SA group `mcp-servers-restricted` only.
3. **Token path (MVP):** **Option A** — public canonical token URL on live
   issuer `https://mcp-gateway.rynocrypto.com/realms/mcp-gateway` (RO evidence:
   discovery 200; fake-client POST → Keycloak 401; no Access challenge).
   Option B (Access-hardened M2M route) = follow-on; Option C = Phase 2
   edge-gateway mint.
4. **Bindings (names only):** `KEYCLOAK_TOKEN_URL`, `KEYCLOAK_ISSUER`,
   `X402_IDP_CLIENT_ID_MCP`, `X402_IDP_CLIENT_ID_AGENT`,
   `X402_IDP_PRIVATE_KEY_MCP`, `X402_IDP_PRIVATE_KEY_AGENT` (per-kind PKCS#8;
   Worker mints fresh `private_key_jwt` per token request). Static
   `X402_IDP_CLIENT_ASSERTION*` ignored; `client_secret` deprecated for live
   client-jwt.
5. **Ansible:** default-off `x402WorkerClients` in vendored
   `keycloak-configure` + role defaults; **do not apply** until Elvis OK;
   PR shape documented; open from ansible-capable checkout.
6. **OBO:** additive clients only; preserve
   `mcp-gateway-web` → `btc-insights-mcp-server` exchange; do not Access-gate
   the whole public hostname.
7. **Elvis OK** required before Keycloak create, BWS writes, Helm, Access,
   Tunnel/DNS, Worker secret inject, or settle arm — copy-paste prompts in
   Project store mutate-prep.

## Open Elvis decisions (confirm or override defaults)

| ID             | Default                                          | Topic                                         |
| -------------- | ------------------------------------------------ | --------------------------------------------- |
| Scope S1/S2/S3 | **S1**                                           | Path scopes vs stock `…/read\|execute`        |
| Token A/B      | **A**                                            | Public token URL vs Access-hardened M2M route |
| Authenticator  | **`private_key_jwt` per-request mint**           | secret-only dead on client-jwt KC 26          |
| Secret shape   | **Per-kind** `X402_IDP_PRIVATE_KEY_{MCP\|AGENT}` | static assertion removed                      |

## Non-claims

No Keycloak/realm/client create, no Tunnel/DNS/Access apply, no wrangler
deploy/arm, no ansible apply from this PR.
