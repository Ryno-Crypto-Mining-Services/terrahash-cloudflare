# Handoff: Ansible / Keycloak / Tunnel (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
**Plan SoT (Project store):** `docs/x402-keycloak-clients-token-path.md`
(coordinator store; TA-280)  
**Mutate prep (Project store):** `docs/x402-keycloak-clients-mutate-prep.md`
(TA-283 — Elvis decision prompts + mutate sequence)  
**S1 seed (this repo):** [`x402-keycloak-s1-seed.yaml`](./x402-keycloak-s1-seed.yaml)  
**Ansible PR shape:** [`../plans/x402-keycloak-s1-ansible-pr-shape.md`](../plans/x402-keycloak-s1-ansible-pr-shape.md)  
**Do not apply** from this handoff alone — Elvis approval required for IaC,
Tunnel, DNS, Keycloak client creation, Access, deploy/arm.

## Locked default recommendation (TA-283)

| Decision        | Default                                  | Notes                                                                           |
| --------------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| Scope model     | **S1**                                   | Path scopes `mcp-servers-restricted/<slug>` matching `scopes.yml` / paid-routes |
| Authenticator   | **`private_key_jwt`** (per-request mint) | Worker signs from `X402_IDP_PRIVATE_KEY_{MCP\|AGENT}`; static assertion removed |
| Token path      | **Option A**                             | Public canonical token URL on live issuer — no Access mutate                    |
| Clients         | `x402-worker-mcp` / `x402-worker-agent`  | Never reuse `mcp-gateway-m2m` or `mcp-gateway-web`                              |
| Chart/role gate | **`enabled: false`** until Elvis OK      | Config-as-code only                                                             |

Near-term revenue path; non-blocking AppSec polish (Option B, split bindings)
stays deferred.

## Keycloak IaC proposal (config only — not applied)

Register two confidential clients (bindings, not hardcoded hosts in Worker
source):

| Client              | Grant                | Auth                                                        |
| ------------------- | -------------------- | ----------------------------------------------------------- |
| `x402-worker-mcp`   | `client_credentials` | `private_key_jwt` only (Worker mints assertion per request) |
| `x402-worker-agent` | `client_credentials` | `private_key_jwt` only (Worker mints assertion per request) |

Assign **only** path-scoped scopes from
`apps/x402-gateway/config/scopes.yml` (generated from fixtures), plus the
**optional** OBO subject scope below. Never unrestricted / admin /
registration scopes. Do **not** seed stock
`mcp-servers-restricted/read|execute` for x402 path auth.

MVP MCP **default** client scopes (path):

- `mcp-servers-restricted/btc-insights`
- `mcp-servers-restricted/dummy-fixture`
- `mcp-servers-restricted/profitability-advisor`

**Optional** client scope (both `x402-worker-mcp` and `x402-worker-agent`;
Hermes live — not a default so it does not widen every token):

- `mcp-gateway-web-obo-subject` — audience mapper injects `mcp-gateway-web`
  into subject `aud` so registry auth-server OBO succeeds. Worker mint
  **must** request it beside `row.requiredScope` via
  `assembleKeycloakMintScope` (`apps/x402-gateway/src/idp/keycloak.ts`).
  Path scope alone → `obo_exchange_failed`; path + OBO subject →
  initialize 200 + tools/list (Hermes live).

Agent path scopes: `[]` until agent price rows exist. **AppSec #54 L3:** do
**not** assign agent SA to `mcp-servers-restricted` until agent price rows +
path scopes exist — empty OAuth scopes + that group maps (upstream
`docs/scopes.md` / `docs/keycloak-agent-m2m.md`) to
`mcp-servers-restricted/read|execute` and can authorize every server listed
in those Mongo `mcp_scopes` docs. MCP client may keep
`service_account_group: mcp-servers-restricted` only with S1 path scopes +
tightened registry seed; agent seed sets `service_account_group: null`.

### Scope model (S1 locked as recommendation)

Worker/ADR uses OAuth scopes `mcp-servers-restricted/<slug>`. Live
`keycloak-configure` today creates `mcp-servers-restricted/read|execute` +
groups. **S1** adds path client scopes + matching registry Mongo/custom_scopes.
S2/S3 remain documented fallbacks in the plan SoT only if Elvis rejects S1.

Document service-account group → registry mapping after a redacted token
sample exists (currently **UNVERIFIED** offline —
`KEYCLOAK_SERVICE_ACCOUNT_GROUP_MAPPING_NOTE`).

## Token reachability (Workers → Keycloak)

| Option                          | Summary                                                                                                                                                            | MVP pick                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| **A**                           | Public canonical token URL on `mcp-gateway.rynocrypto.com` (issuer already live; RO evidence: discovery 200, fake-client POST → Keycloak 401, no Access challenge) | **Recommended / locked default**                  |
| **B**                           | Narrow Access-protected M2M token route + Worker service token                                                                                                     | Follow-on hardening only; must not break OBO/JWKS |
| **C**                           | Phase 2 mint inside edge-gateway on private path                                                                                                                   | Deferred (ADR Phase 2)                            |
| MagicsDNS / Tailscale token URL | Reject for Workers                                                                                                                                                 | —                                                 |

Proposed binding values (names only; set after Elvis OK — never hardcode in
Worker source):

```text
KEYCLOAK_ISSUER    = https://mcp-gateway.rynocrypto.com/realms/mcp-gateway
KEYCLOAK_TOKEN_URL = https://mcp-gateway.rynocrypto.com/realms/mcp-gateway/protocol/openid-connect/token
```

### Worker binding cross-check (`apps/x402-gateway`)

| Binding                                           | Kind         | Matches S1 seed?                                    |
| ------------------------------------------------- | ------------ | --------------------------------------------------- |
| `KEYCLOAK_TOKEN_URL`                              | var          | Option A URL after OK                               |
| `KEYCLOAK_ISSUER`                                 | var          | Same issuer string (also assertion `aud`)           |
| `X402_IDP_CLIENT_ID_MCP` / `_AGENT`               | var optional | Empty → `x402-worker-*`                             |
| `X402_IDP_PRIVATE_KEY_MCP`                        | secret       | PKCS#8 PEM — mint assertion for mcp (unique `jti`)  |
| `X402_IDP_PRIVATE_KEY_AGENT`                      | secret       | PKCS#8 PEM — mint assertion for agent               |
| `X402_IDP_JWKS_KID_MCP` / `_AGENT`                | var optional | JWKS `kid` in assertion header                      |
| `X402_IDP_CLIENT_SECRET_MCP` / `_AGENT`           | secret       | **Deprecated** local/test only; live client-jwt N/A |
| `X402_IDP_CLIENT_ASSERTION*`                      | —            | **Removed / ignored** (single-use `jti` on KC 26)   |
| `scopes.yml` / `paid-routes.json` `requiredScope` | config       | **Exact S1 path scopes** — no Worker rename         |
| Mint `scope` form field                           | Worker code  | `requiredScope` + `mcp-gateway-web-obo-subject`     |

**AppSec #54 leads — Worker code status:**

1. **L1 — static assertion reuse:** **FIXED** in Worker — mints RS256
   `client_assertion` per token request (`src/idp/assertion.ts` +
   `keycloak.ts`). Keycloak attrs `oidc.token.endpoint.auth.signing.alg` +
   `token.endpoint.auth.signing.max.exp` must stay set for live clients.
2. **L2 — shared bindings:** **FIXED** — per-kind
   `X402_IDP_PRIVATE_KEY_MCP` / `_AGENT` (and optional kids). Do not inject
   legacy shared `X402_IDP_CLIENT_ASSERTION` / `X402_IDP_CLIENT_SECRET`.
   AppSec **#55 L1**: `idpClientSecretForKind` no longer falls back to shared
   `X402_IDP_CLIENT_SECRET` (fail-closed per kind).
3. **L3 — agent group:** Drop agent SA group until price rows (seed now
   `null`). Registry group→scope authz confirmed from upstream docs (not
   live token).
4. **L4 — Option A + secret fallback:** Public token URL remains Option A.
   **`client_secret` fallback is dead** for live client-jwt clients (needs
   `client_assertion_type`). WAF/Access still Elvis-owned; cross-ref ansible
   **#59 HIGH**.
5. Registry Mongo path-scope seed still required for auth-server to accept S1
   `scope` claims (separate Elvis OK).

**HOLD:** no wrangler deploy, no staging/prod secret inject, no Access/settle
from docs merge alone. Hermes inject steps after merge: Project store
`docs/x402-worker-assertion-mint.md`.

## Exact ansible / chart paths proposed (do not apply)

Repo `terrahash-ansible` @ pin used for live OBO (`ec69ae3` / chart 0.1.2).
Full deferred PR shape:
[`../plans/x402-keycloak-s1-ansible-pr-shape.md`](../plans/x402-keycloak-s1-ansible-pr-shape.md).

| Path                                                                      | Intent                                              |
| ------------------------------------------------------------------------- | --------------------------------------------------- |
| `charts/vendor/mcp-gateway-registry/keycloak-configure/values.yaml`       | default-off `x402WorkerClients`                     |
| `…/keycloak-configure/templates/configmap.yaml`                           | idempotent client + path-scope create; preserve OBO |
| `…/mcp-gateway-registry-stack/values.yaml`                                | pass-through                                        |
| `roles/mcp_gateway_registry/defaults/main.yml`                            | `*_x402_worker_clients_enabled: false`              |
| `roles/mcp_gateway_registry/templates/values-mcp-gateway-registry.yml.j2` | render block                                        |
| `inventory/autopilot-k3s/group_vars/all.yml`                              | leave false; comments only until OK                 |
| `charts/vendor/mcp-gateway-registry/VENDOR.md`                            | patch + repackage note                              |
| offline tests under `tests/mcp_gateway_registry/`                         | assert fail-closed defaults                         |

**Ansible mutate PR:** open from ansible-capable checkout after Elvis §1
decisions; keep `enabled: false`. Do not Helm-apply from merge.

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

See Project store mutate-prep (copy-paste prompts). Minimum next reply:

1. Confirm **S1** + **private_key_jwt** + **Option A** (or explicit alternate)
2. Confirm no Access on shared public hostname for MVP
3. Confirm no reuse of `mcp-gateway-m2m` / `mcp-gateway-web`
4. Separate OK per step: merge docs → ansible default-off → live clients →
   BWS → Worker inject → redacted token → settle arm
