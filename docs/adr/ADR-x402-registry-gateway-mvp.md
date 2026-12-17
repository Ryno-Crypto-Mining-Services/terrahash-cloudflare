# ADR: x402 registry-gateway MVP (per-session MCP/agent sale)

**Status:** Accepted for local MVP implementation (2026-11-23)  
**Repo:** `terrahash-cloudflare` (`apps/x402-gateway`)  
**Does not authorize:** wrangler deploy, secrets/vars apply, Tunnel/DNS,
Keycloak/realm/client creation, registry registration, mainnet, or live settle.

## Context

Autopilot hosts private MCP servers and A2A agents behind
`mcp-gateway-registry`. Customers use the canonical public registry hostname
`mcp-gateway.rynocrypto.com` (Tunnel → ClusterIP), not Tailscale MagicsDNS.
`apps/x402-gateway` already runs Coinbase CDP Path B (resource server + hosted
facilitator) for diagnostic ping and Option B HTTP product, default-off.

Product need: sell **per-session** access to one registry slug (one MCP server
or one agent) at a fixed price, then forward authenticated calls through the
registry gateway as a **Keycloak machine client**. Adding a backend =
registry entry + `scopes.yml` line + price-table row (no Worker code change).

## Decision

### Collapsed MVP chain

```text
client
  → x402-gateway Worker
       (402 / verify / settle via CDP Path B;
        Layer B session JWT;
        Keycloak client_credentials as Layer A)
  → mcp-gateway-registry gateway (allowlisted REGISTRY_GATEWAY_BASE_URL)
  → MCP server / agent backend
```

`apps/edge-gateway` continues to own `POST /v1/invocations` → nexus-api and is
**unchanged** in MVP.

### Why collapse

1. Session pricing + CDP settle already live in `x402-gateway`.
2. Registry is the tool/agent front door; edge-gateway remains the Autopilot
   invoke front door.
3. `UpstreamForwarder` + `InternalPaymentContext` seams keep Phase 2 (move
   Keycloak client + header strip + allowlist into edge-gateway via service
   binding) a forwarder swap, not a rewrite of pricing/session logic.

### Reversals (prior “no paid-origin proxy” stance)

| Prior claim                                                | New MVP stance                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| “No paid-origin proxy” / x402 health-stub-only for origins | x402 **may** forward to a **single allowlisted** registry gateway base URL after payment/session checks  |
| `ORIGIN_BASE_URL` forbidden on x402                        | Still **forbidden**. Upstream host is **`REGISTRY_GATEWAY_BASE_URL`** (binding; never caller-supplied)   |
| Validator bans any outbound origin forward                 | Allowlist controlled `fetchImpl` in `src/upstream/*` and `src/idp/*`; open URL forwarding remains banned |

### Fixed product rules

- **IdP = Keycloak.** Realm and hostnames are **bindings**, never hardcoded.
  Two confidential clients: `x402-worker-mcp` and `x402-worker-agent`.
- Price **per MCP server** and **per agent** (slug), never per tool.
- Billing unit = one **entitlement session**: `sessionWindowSeconds` AND
  `sessionCallCap` AND `sessionRateLimit` (required per price row).
- Worker = x402 resource server via `@x402/hono` + CDP Path B. No homemade
  facilitator.
- Entitlement ledger SSOT remains Autopilot `packages/entitlement`. Worker
  session store is advisory vs ledger; **fail closed** if ledger report is
  enabled and intake is unreachable when a grant must be recorded.
- Policies `execute_payment` and `publish_agent_card` stay denied.

### Scope model (implement exactly)

#### Layer A — Keycloak (registry-enforced)

- Clients: confidential `x402-worker-mcp` / `x402-worker-agent`.
- Grant: `client_credentials` only.
- Auth: `private_key_jwt` with Worker per-request mint from
  `X402_IDP_PRIVATE_KEY_{MCP|AGENT}` (unique `jti`); `client_secret` /
  static assertion deprecated for live client-jwt Keycloak 26
  secret binding names only.
- Scopes: path-scoped **restricted** only (`mcp-servers-restricted/...`).
  Never `unrestricted`, admin, or registration scopes.
- `scopes.yml` is generated from registry artifact fixtures (local; no live
  registry). Document how service-account groups appear in tokens vs registry
  mapping; mark **UNVERIFIED** when offline-only.

#### Layer B — Worker-signed JWT (Worker-only; never forwarded upstream)

Scope: `x402.session:<kind>:<slug>`

| Claim                 | Value                                    |
| --------------------- | ---------------------------------------- |
| `iss`                 | `terrahash-x402-gateway`                 |
| `aud`                 | `terrahash-x402-session`                 |
| `sub`                 | payer CAIP-10                            |
| `jti`                 | unique id (counters keyed by jti)        |
| `scope`               | `x402.session:<kind>:<slug>`             |
| `kind`                | `mcp` \| `agent`                         |
| `slug`                | registry slug                            |
| `price`               | frozen at settle (USD string from table) |
| `settle_ref`          | `tx:{hash}`                              |
| `grant_id`            | ledger/grant id when known               |
| `iat` / `nbf` / `exp` | session window                           |
| `cap`                 | session call cap                         |
| `ver`                 | `1`                                      |

> **Note (current contract):** Layer B session JWTs are retired on the
> request path. Paid MCP is per-call Exact (`$0.005` / 5000 atomic); the
> Worker ignores `X-TerraHash-Session-Token`. The table above records the
> original MVP design, not the live handler contract.

Upstream receives only the Keycloak Layer A bearer + a **signed payer/settle
header** (not a Layer B JWT).

### Route and config

- Price table: `apps/x402-gateway/config/paid-routes.json` (+ TS schema).
- Route: `POST /v1/paid/:kind/:slug` with `kind ∈ {mcp,agent}`.
- Unknown or `enabled=false` → **404** (no 402).
- Defaults: `X402_SETTLE_MODE=stub`; every new price row `enabled=false`;
  production fail-closed; mainnet requires `X402_MAINNET_OPT_IN`.

### Session enforcement order

1. Match kind/slug → unknown/disabled → 404.
2. Reject batch JSON-RPC / streaming Accept.
3. Reject caller-forged payment-context headers.
4. Classify method (header ↔ body cross-check).
5. Free method → rate-limit → Keycloak mint → forward (no Layer B required).
6. Valid Layer B JWT for this slug → store increment by `jti` → forward.
7. Else session-opening without token → 402 at table price / verify+settle.
8. On settle → create Layer B JWT + store grant keyed `tx:{hash}` + jti;
   report entitlement (default-off); forward.
9. Expired / exhausted / wrong-slug / revoked / price mismatch → fresh 402.
10. Idempotency key + payer → same session; one settle = one grant.

Free methods: MCP `initialize`, `ping`, `tools/list`, and
`notifications/initialized` only. `notifications/cancelled|progress` and
unknown `notifications/*`, plus A2A `tasks/get|cancel|status|resubscribe`,
are `session_continuing` and **require an existing Layer B JWT** — payment
alone must not open a grant on those methods. Tool names are not priced.

Residual (Phase 2): Layer B proves the payer bought the slug session; it
does not yet bind JSON-RPC task ids to `claims.sub`/`jti`. Cross-payer
isolation of shared Keycloak tasks needs a durable task-id allowlist on
the grant (or registry-side ownership).

JSON-RPC errors as HTTP 200 inside a paid session **count against the call
cap** (no refund).

### Forwarding

- `UpstreamForwarder.forward(ctx, request)` with MVP
  `RegistryGatewayForwarder` (`src/upstream/registryGateway.ts`).
- Strip caller `X-Autopilot-*`, `Authorization`, `PAYMENT-CONTEXT`,
  `CF-Access-*`, all `X-Forwarded-*` / `Forwarded` / `X-Real-IP`, and
  `Mcp-Session-Id` before forward; attach request id; attach Keycloak
  bearer; attach signed payer/settle header. Never forward Layer B JWT
  upstream. Sanitize upstream responses: drop `Set-Cookie`,
  `Mcp-Session-Id`, `cf-access-*`, and `Access-Control-*` before returning
  to the public client (no CORS leak / no Access or MCP session cookie on
  the Worker host).
- Define `InternalPaymentContext` for Phase 2 edge-gateway hops; Phase 2 still
  owns that asymmetric context. **TA-345 (MVP transport):** optional
  `REGISTRY_GATEWAY` Workers service-binding Fetcher may isolate registry MCP
  prime/forward from the Keycloak public fetch path when settle is armed —
  distinct from Phase 2 InternalPaymentContext / edge-gateway ownership.
  Hostname split remains the primary lever for an external registry origin.
- Handler status ≥400, timeout, or Keycloak mint failure **cancels settle**.

### Storage

- `SessionStore` (`get` / `put` / `increment` by jti / `revoke`) with in-memory
  impl for tests and default runtime.
- Durable Object path implemented (`SessionLedgerDO` +
  `X402_SESSION_STORE_BACKEND=durable` + binding `SESSION_LEDGER`); **checked-in
  wrangler leaves the binding disabled**. Fail closed when durable is selected
  but unreachable. Free methods do not use the store.
- Autopilot `packages/entitlement` remains SSOT; Worker store is enforcement
  cache; entitlement-report is advisory sync.
- Live sale still blocked until Elvis enables the durable binding (and other
  open conflicts).

## Conflicts table

| ID      | Conflict                                                                             | Evidence                                                                                                                                                                                                                                                                     | Resolution / open question                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **(a)** | Direct hostnames (`mcp.` / `a2a.` / `insights.` / `mcp-gateway.`) can bypass payment | Public path plan; customer front door `mcp-gateway.rynocrypto.com`                                                                                                                                                                                                           | **Open (Elvis):** which hostnames remain free/operator-only vs must use `terrahash-x402.*`. MVP sells via x402 routes only; no DNS/Tunnel edits.                                                                                                                                                                                                                                                                                                                           |
| **(b)** | BTC Insights in-origin x402 seller can double-charge                                 | `security/x402_seller.py` wraps FastMCP tools with CDP settle                                                                                                                                                                                                                | **MVP:** disable origin seller for Worker-sold slugs. Handoff to btc-insights. **Open:** cross-repo enforcement.                                                                                                                                                                                                                                                                                                                                                           |
| **(c)** | Registry artifacts lack price/session fields                                         | Autopilot/btc-insights registration JSON                                                                                                                                                                                                                                     | **MVP:** Worker `paid-routes.json` is price SSOT; CI mirrors slug/path (+ optional price) via local fixture. **Open:** extend registration schema later.                                                                                                                                                                                                                                                                                                                   |
| **(d)** | cloudflared route + app-ingress NetPol gaps                                          | Ansible NetPol allows same-ns, Tailscale, cloudflared→8080                                                                                                                                                                                                                   | **Open (ops):** confirm Worker→registry path. Code uses allowlisted base URL only.                                                                                                                                                                                                                                                                                                                                                                                         |
| **(e)** | Keycloak reachability from Workers                                                   | **Elvis 2026-11-23:** public OBO live (`ec69ae3…`); host `https://mcp-gateway.rynocrypto.com`; issuer `https://mcp-gateway.rynocrypto.com/realms/mcp-gateway`; RFC 8693 OBO works for web→btc-insights; chart 0.1.2; initialize/tools/list 200 at `/registry/btc-insights/`. | **Fixed:** IdP product is Keycloak; realm/host via bindings. Public issuer hostname exists. **Open design (do not live-test):** Workers `client_credentials` for `x402-worker-mcp` / `x402-worker-agent` (not OBO), private_key_jwt client registration, path-scoped restricted scopes, and whether token URL stays public vs private Tunnel. Options: (1) public token endpoint, (2) Tunnel hostname for M2M only, (3) Phase 2 move mint to edge-gateway on private path. |
| **(f)** | Entitlement ledger process-local; no Worker storage binding                          | Autopilot `packages/entitlement` memory vs sqlite                                                                                                                                                                                                                            | **MVP:** in-memory store for tests; DO/KV proposal; live sale blocked on durable ledger. Fail closed when report enabled and intake fails.                                                                                                                                                                                                                                                                                                                                 |
| **(g)** | MCP protocol session vs x402 entitlement session                                     | Artifacts advertise MCP `2025-06-18`; assignment pin mention `2026-07-28`                                                                                                                                                                                                    | **Resolution:** Layer B entitlement session is orthogonal to MCP `initialize` protocol session. Free `initialize` does not open Layer B. **Open:** confirm whether pin moves to `2026-07-28` before coupling any protocol-session fields.                                                                                                                                                                                                                                  |

Conflicts that block **live** sale but not local mocked coding: (a), (d), (e)
client_credentials wiring, (f), (g) pin confirmation.

## Phase 2 plan (spec only)

```text
client → x402-gateway (402, verify, settle, Layer B session)
       → (service binding + InternalPaymentContext)
       → edge-gateway (Keycloak client, header strip, origin allowlist)
       → registry gateway → backend
```

`InternalPaymentContext` claims: `slug`, `payer`, `settle_ref`, `session_exp`,
`aud`, `jti`; short TTL; HMAC signature (MVP); binding names only. Consumers
must reject `session_exp <= now` and replayed `jti` (durable seen-jti store).

edge-gateway: accept binding requests only with valid context; hold registry
allowlist + Keycloak clients; strip headers; reject missing context; keep
`/v1/invocations` ownership.

## Consequences

- Local tests mock CDP, registry gateway, and Keycloak token endpoint.
- CI validates price rows + registry fixture mirror + generated `scopes.yml`.
- Production fail-closed until Elvis arms settle, durable store, Keycloak
  clients, and resolves open conflicts.
