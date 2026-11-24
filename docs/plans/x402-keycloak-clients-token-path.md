# Plan: x402 Keycloak machine clients + Workers token path

**Status:** Plan / docs only — **no live mutate**  
**Date:** 2026-11-23  
**ADR:** [`../adr/ADR-x402-registry-gateway-mvp.md`](../adr/ADR-x402-registry-gateway-mvp.md) (conflict **e**)  
**Handoff:** [`../handoff/x402-registry-ansible.md`](../handoff/x402-registry-ansible.md)

Full Elvis-facing plan (checklist, evidence, ansible paths) also lives in the
Project store as `docs/x402-keycloak-clients-token-path.md` (TA-280).

## Recommendation

1. **Clients:** confidential `x402-worker-mcp` / `x402-worker-agent`;
   `client_credentials` only; prefer `private_key_jwt`; scopes from
   `apps/x402-gateway/config/scopes.yml` only (never unrestricted / admin /
   registration). Do **not** reuse `mcp-gateway-m2m` or `mcp-gateway-web`.
2. **Token path (MVP):** **Option A** — public canonical token URL on live
   issuer `https://mcp-gateway.rynocrypto.com/realms/mcp-gateway` (RO evidence:
   discovery 200; fake-client POST → Keycloak 401; no Access challenge).
   Option B (Access-hardened M2M route) = follow-on; Option C = Phase 2
   edge-gateway mint.
3. **Bindings (names only):** `KEYCLOAK_TOKEN_URL`, `KEYCLOAK_ISSUER`,
   `X402_IDP_CLIENT_ID_MCP`, `X402_IDP_CLIENT_ID_AGENT`,
   `X402_IDP_CLIENT_ASSERTION`, `X402_IDP_CLIENT_SECRET`.
4. **Ansible:** propose default-off `x402WorkerClients` in vendored
   `keycloak-configure` + role defaults; **do not apply**; ansible PR deferred
   until Elvis picks scope model S1/S2/S3.
5. **OBO:** additive clients only; preserve
   `mcp-gateway-web` → `btc-insights-mcp-server` exchange; do not Access-gate
   the whole public hostname.
6. **Elvis OK** required before Keycloak create, BWS writes, Helm, Access,
   Tunnel/DNS, Worker secret inject, or settle arm — see handoff checklist.

## Open Elvis decisions

| ID             | Topic                                                        |
| -------------- | ------------------------------------------------------------ |
| Scope S1/S2/S3 | Path scopes `mcp-servers-restricted/<slug>` vs stock `…/read | execute` |
| Token A/B      | Keep public token URL vs Access-hardened M2M route           |
| Authenticator  | `private_key_jwt` first vs secret-only MVP                   |
| Secret shape   | Single Worker secret vs split mcp/agent bindings             |

## Non-claims

No Keycloak/realm/client create, no Tunnel/DNS/Access apply, no wrangler
deploy/arm, no ansible apply from this PR.
