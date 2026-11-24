# Handoff: Ansible / Keycloak / Tunnel (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
**Plan SoT (Project store):** `docs/x402-keycloak-clients-token-path.md`
(coordinator store; TA-280)  
**Do not apply** from this handoff alone — Elvis approval required for IaC,
Tunnel, DNS, Keycloak client creation, Access, deploy/arm.

## Keycloak IaC proposal (proposed — not applied)

Register two confidential clients in realm bindings (not hardcoded hosts):

| Client              | Grant                | Auth                                      |
| ------------------- | -------------------- | ----------------------------------------- |
| `x402-worker-mcp`   | `client_credentials` | prefer `private_key_jwt`; secret fallback |
| `x402-worker-agent` | `client_credentials` | prefer `private_key_jwt`; secret fallback |

Assign **only** path-scoped `mcp-servers-restricted/<slug>` scopes from
`apps/x402-gateway/config/scopes.yml` (generated from fixtures). Never
unrestricted / admin / registration scopes. **Do not** reuse
`mcp-gateway-m2m` (stock SA is unrestricted) or `mcp-gateway-web` (OBO
requester for BTC Insights).

### Scope-model gap (Elvis)

Worker/ADR uses OAuth scopes `mcp-servers-restricted/<slug>`. Live
`keycloak-configure` creates `mcp-servers-restricted/read|execute` + groups.
Elvis must pick S1 (add path scopes + registry Mongo docs), S2 (align Worker
to stock read/execute), or S3 (group-only). Recommend **S1**. Details in the
plan SoT §1.2.

Document service-account group → registry mapping after a redacted token
sample exists (currently **UNVERIFIED** offline).

## Token reachability (Workers → Keycloak)

| Option                          | Summary                                                                                                                                                            | MVP pick                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| **A**                           | Public canonical token URL on `mcp-gateway.rynocrypto.com` (issuer already live; RO evidence: discovery 200, fake-client POST → Keycloak 401, no Access challenge) | **Recommended**                                   |
| **B**                           | Narrow Access-protected M2M token route + Worker service token                                                                                                     | Follow-on hardening only; must not break OBO/JWKS |
| **C**                           | Phase 2 mint inside edge-gateway on private path                                                                                                                   | Deferred (ADR Phase 2)                            |
| MagicsDNS / Tailscale token URL | Reject for Workers                                                                                                                                                 | —                                                 |

Proposed binding values (names only; set after Elvis OK — never hardcode in
source):

```text
KEYCLOAK_ISSUER    = https://mcp-gateway.rynocrypto.com/realms/mcp-gateway
KEYCLOAK_TOKEN_URL = https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token
```

Worker bindings already declared in `apps/x402-gateway/src/env.ts`:
`KEYCLOAK_TOKEN_URL`, `KEYCLOAK_ISSUER`, `X402_IDP_CLIENT_ID_MCP`,
`X402_IDP_CLIENT_ID_AGENT`, `X402_IDP_CLIENT_ASSERTION` (prefer),
`X402_IDP_CLIENT_SECRET` (fallback).

## Exact ansible / chart paths proposed (do not apply)

Repo `terrahash-ansible` @ pin used for live OBO (`ec69ae3` / chart 0.1.2):

| Path                                                                      | Intent                                                   |
| ------------------------------------------------------------------------- | -------------------------------------------------------- |
| `charts/vendor/mcp-gateway-registry/keycloak-configure/values.yaml`       | default-off `x402WorkerClients`                          |
| `…/keycloak-configure/templates/configmap.yaml`                           | idempotent client + scope create; preserve `oboExchange` |
| `…/mcp-gateway-registry-stack/values.yaml`                                | pass-through                                             |
| `roles/mcp_gateway_registry/defaults/main.yml`                            | `*_x402_worker_clients_enabled: false`                   |
| `roles/mcp_gateway_registry/templates/values-mcp-gateway-registry.yml.j2` | render block                                             |
| `inventory/autopilot-k3s/group_vars/all.yml`                              | leave false; comments only until OK                      |
| `charts/vendor/mcp-gateway-registry/VENDOR.md`                            | patch + repackage note                                   |
| offline tests under `tests/mcp_gateway_registry/`                         | assert fail-closed defaults                              |

**Ansible mutate PR deferred** until Elvis picks S1/S2/S3 + Option A/B.
Do not flip inventory or Helm-apply from a docs merge.

## Live public issuer / OBO — do not break

- Issuer: `https://mcp-gateway.rynocrypto.com/realms/mcp-gateway`
- OBO: `mcp-gateway-web` → `btc-insights-mcp-server` (`market:read`); inventory
  `mcp_gateway_registry_obo_exchange_enabled: true`
- Additive `x402-worker-*` only; never clear OBO attributes on full-client PUT
  without re-running `setup_obo_exchange`
- Do **not** put Cloudflare Access on the whole public hostname for MVP M2M
  hardening (would break customer OBO / discovery / registry)

## cloudflared / NetPol / gateway forward (open)

- Option A token mint = public HTTPS (no NetPol change).
- Worker→registry **MCP forward** still uses allowlisted
  `REGISTRY_GATEWAY_BASE_URL` via Tunnel→registry container :8080; app-ingress
  NetPol already admits `cloudflared`. Verify path/port before arm — ADR
  conflict (d).
- Do **not** widen NetPol beyond documented peers without AppSec review.

## Direct hostname close (open — Elvis)

Decide which of `mcp.` / `a2a.` / `insights.` / `mcp-gateway.` remain
operator/free vs must terminate on `terrahash-x402.*` paid session routes
(ADR conflict a).

## Elvis OK checklist (before any mutate)

See plan SoT §6. Minimum:

1. Scope model S1/S2/S3 + token Option A/B
2. Confirm no Access on shared public hostname for MVP
3. Additive clients only; regression-check OBO + `/registry/btc-insights/`
4. Separate OK for BWS creates, Helm apply, Worker secret inject, settle arm
