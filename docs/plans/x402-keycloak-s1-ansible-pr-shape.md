# Deferred ansible PR shape: S1 x402 Worker clients (default-off)

**Status:** Shape only — **no** terrahash-ansible branch from this cloudflare
environment (gh identity cannot write that private repo). Open the ansible PR
from an ansible-capable agent/checkout after Elvis locks S1 (see Project store
`docs/x402-keycloak-clients-mutate-prep.md`).

**Pin reference:** live OBO chart family `0.1.2` / ansible main around
`ec69ae3`. Rebase onto current `terrahash-ansible` `main` when opening.

**HOLD:** inventory stays false; no Helm upgrade; no live client create from
merge alone.

Seed contract (names only):
[`../handoff/x402-keycloak-s1-seed.yaml`](../handoff/x402-keycloak-s1-seed.yaml).

---

## 1. Files to change

| Path                                                                             | Change                                                                                                                                 |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `charts/vendor/mcp-gateway-registry/keycloak-configure/values.yaml`              | Add `x402WorkerClients` block (default `enabled: false`)                                                                               |
| `charts/vendor/mcp-gateway-registry/keycloak-configure/templates/configmap.yaml` | Gate new helpers on `ENABLE_X402_WORKER_CLIENTS`; call **after** `create_clients` + **after** `setup_obo_exchange` so OBO is preserved |
| `charts/vendor/mcp-gateway-registry/mcp-gateway-registry-stack/values.yaml`      | Pass-through defaults under `keycloak-configure.x402WorkerClients`                                                                     |
| `roles/mcp_gateway_registry/defaults/main.yml`                                   | `mcp_gateway_registry_x402_worker_clients_enabled: false` + scope list vars                                                            |
| `roles/mcp_gateway_registry/templates/values-mcp-gateway-registry.yml.j2`        | Render `keycloak-configure.x402WorkerClients`                                                                                          |
| `inventory/autopilot-k3s/group_vars/all.yml`                                     | Comment block only; leave enabled false                                                                                                |
| `charts/vendor/mcp-gateway-registry/VENDOR.md`                                   | Local patch note + repackage `keycloak-configure` chart version if required by family process                                          |
| `tests/mcp_gateway_registry/test_offline.py` (or new)                            | Assert enabled=false by default; when fixture-enabled, clients lack unrestricted scopes                                                |

Do **not** invent secret values in git. Prefer chart Secret refs / existing
`global.existingKeycloakClientSecret` patterns for JWKS/cert material later —
refs only.

---

## 2. Proposed `values.yaml` block (`keycloak-configure`)

```yaml
# Additive x402 Workers machine clients (S1). Default off — Elvis OK +
# inventory flip required before live Job creates clients.
x402WorkerClients:
  enabled: false
  authenticator: private_key_jwt # fallback: client-secret via Worker binding
  # AppSec #54 L3: per-client SA group — agent must stay null until price rows.
  serviceAccountGroup: mcp-servers-restricted # default for mcp only
  clients:
    - clientId: x402-worker-mcp
      serviceAccountGroup: mcp-servers-restricted
      scopes:
        - mcp-servers-restricted/btc-insights
        - mcp-servers-restricted/dummy-fixture
        - mcp-servers-restricted/profitability-advisor
    - clientId: x402-worker-agent
      serviceAccountGroup: null
      scopes: []
```

Mirror the same under umbrella
`mcp-gateway-registry-stack/values.yaml` → `keycloak-configure.x402WorkerClients`.

---

## 3. Role defaults + values template

```yaml
# roles/mcp_gateway_registry/defaults/main.yml
mcp_gateway_registry_x402_worker_clients_enabled: false
mcp_gateway_registry_x402_worker_authenticator: private_key_jwt
mcp_gateway_registry_x402_worker_sa_group: mcp-servers-restricted # mcp default
mcp_gateway_registry_x402_worker_agent_sa_group: null # AppSec #54 L3
mcp_gateway_registry_x402_worker_mcp_scopes:
  - mcp-servers-restricted/btc-insights
  - mcp-servers-restricted/dummy-fixture
  - mcp-servers-restricted/profitability-advisor
mcp_gateway_registry_x402_worker_agent_scopes: []
```

In `values-mcp-gateway-registry.yml.j2` under `keycloak-configure:`:

```yaml
x402WorkerClients:
  enabled:
    { { mcp_gateway_registry_x402_worker_clients_enabled | bool | lower } }
  authenticator:
    { { mcp_gateway_registry_x402_worker_authenticator | to_json } }
  serviceAccountGroup:
    { { mcp_gateway_registry_x402_worker_sa_group | to_json } }
  clients:
    - clientId: x402-worker-mcp
      scopes: { { mcp_gateway_registry_x402_worker_mcp_scopes | to_json } }
    - clientId: x402-worker-agent
      scopes: { { mcp_gateway_registry_x402_worker_agent_scopes | to_json } }
```

---

## 4. `configmap.yaml` Job behavior (sketch)

Wire env `ENABLE_X402_WORKER_CLIENTS` from chart value (same pattern as
`ENABLE_OBO_EXCHANGE` / `ENABLE_DCR_CONFIG`).

When enabled:

1. **Create path client scopes** (idempotent list-before-create), same style as
   `create_scopes()` — names exactly
   `mcp-servers-restricted/<slug>` from values (never unrestricted).
2. **Upsert** confidential clients `x402-worker-mcp` / `x402-worker-agent`:
   - `serviceAccountsEnabled: true`
   - standard / implicit / direct **false**
   - `fullScopeAllowed: false`, `publicClient: false`
   - Prefer `clientAuthenticatorType` for JWT / `private_key_jwt`; secret only
     if fallback path is wired via Secret mount (names/refs — no plaintext in
     git)
3. Assign **only** listed scopes as default client scopes (do **not** copy
   `setup_m2m_scopes` which grants unrestricted to `mcp-gateway-m2m`).
4. Place **mcp** SA user in group `mcp-servers-restricted` **only** when
   configured. **Do not** assign agent SA to that group while
   `serviceAccountGroup` / agent scopes are empty (AppSec #54 L3).
5. Run **after** `setup_obo_exchange` so `create_clients` PUTs cannot erase OBO
   flags on `mcp-gateway-web`. Do **not** mark x402 clients as OBO requesters.
6. When `enabled: false`, print skip and exit that branch cleanly.

Hard rules in script comments:

- Never assign `mcp-servers-unrestricted*` / admin / registration scopes.
- Never reuse or rewrite `mcp-gateway-m2m` for x402.
- Never disable OBO on `mcp-gateway-web`.

---

## 5. Offline test expectations

- Rendered values with defaults → `x402WorkerClients.enabled: false`.
- Fixture with `enabled: true` → both client ids present; scope list excludes
  `unrestricted`; SA group is restricted-only.
- Inventory Autopilot group_vars does not set enabled true.

---

## 6. Admin fallback (if chart PR lags)

Use Project store mutate-prep §3 Step C admin steps (manual Keycloak console /
kcadm). Still require Elvis OK per step. Registry Mongo path-scope seed remains
a separate OK.

---

## 7. Non-claims

This document does not authorize Helm apply, inventory flip, BWS writes,
Tunnel/DNS/Access, wrangler deploy, or settle arm.
