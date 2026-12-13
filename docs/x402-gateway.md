# x402 gateway Worker (CDP Path B interim / MG Path A future)

**Status:** Replacement for the legacy dashboard Worker
`terrahash-x402-worker-production`. Implemented in this repository as
`apps/x402-gateway`.

While Cloudflare Monetization Gateway remains **closed beta**, this Worker
supports **Coinbase CDP Path B** (resource server + CDP facilitator). Path B is
**default-off** (`X402_SETTLE_MODE=stub`). MG Path A remains the future Phase B
primary settle design (`MONETIZATION_GATEWAY_MODE=stub` until founder-enabled).

Milestones stay separate: CDP facilitator correctness ≠ Bazaar indexing ≠
retail Coinbase MCP curated-catalog acceptance.

## What this Worker is

| Concern                                                                                       | Owner                                                                            |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Interim 402 / verify / settle on `x402.rynocrypto.com` (canonical; legacy `terrahash-x402.*`) | **CDP Path B** — this Worker as resource server; Coinbase CDP hosted facilitator |
| Bazaar discovery metadata                                                                     | Declared on diagnostic ping via `@x402/extensions/bazaar` (indexing external)    |
| Future zone 402 / settle / `PAYMENT-CONTEXT` mint                                             | Cloudflare **Monetization Gateway** (Path A) — not this Worker                   |
| Autopilot paid invoke + origin auth                                                           | `apps/edge-gateway` → nexus origin                                               |
| Entitlement ledger                                                                            | Autopilot `packages/entitlement`                                                 |
| Free health                                                                                   | `GET /healthz`                                                                   |

## Modes

| `X402_SETTLE_MODE`        | Secrets / flags                      | Behavior                                                                           |
| ------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------- |
| `stub` (Wrangler default) | any                                  | Health only; paid paths `404`; **no settle**                                       |
| `cdp`                     | incomplete / mainnet without opt-in  | `/v1/paid/ping` → `503`                                                            |
| `cdp`                     | complete (testnet or mainnet+opt-in) | `GET /v1/paid/ping` gated by x402 exact USDC via CDP + Bazaar metadata             |
| any                       | product dual flags off (default)     | `GET /v1/paid/insights/network-overview` → `≥400` / `503` (no settle registration) |
| `cdp`                     | product dual flags on + secrets      | Product route settle-registered at `X402_PRODUCT_PRICE`; live Option B delivery    |

Product price is **`X402_PRODUCT_PRICE`** (default `$0.01`, founder-approved
Sepolia intro) and is **distinct** from diagnostic ping **`X402_PRICE`**.
Product settle registration requires **both** `X402_PRODUCT_ENABLED=true` and
`X402_PRODUCT_DELIVERY_READY=true` (TA-221). Public product examples use the
Option B rights-cleared field set only (HI-derived fields forbidden). When open,
the Worker fetches tip height + difficulty from an allowlisted public-chain
explorer and builds the Option B envelope; stale/unavailable → ≥400 so
`@x402/hono` cancels settle (D2).

**Checked-in Wrangler defaults (F-06 / TA-242):**

| Env             | Settle / network / ping               | Product flags   | Paid MCP `btc-insights`                       | Session settle arm                               | Notes                                                                                                                                   |
| --------------- | ------------------------------------- | --------------- | --------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| local (default) | `stub` / `eip155:8453` / `$0.01`      | both `false`    | `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=false`    | `X402_PAID_MCP_SESSION_SETTLE_ENABLED=false`     | Offline / dry-run safe                                                                                                                  |
| **staging**     | **`cdp` / `eip155:84532` / `$0.001`** | **both `true`** | **`X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true`** | **`X402_PAID_MCP_SESSION_SETTLE_ENABLED=false`** | Mint-smoke overlay (402 unpaid); CDP session settle is a separate founder arm (Gate 2)                                                  |
| production      | `cdp` / `eip155:8453` / `$0.001`      | product `false` | `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true`     | `true`                                           | Checked-in production matches the live paid route. `X402_PRODUCT_PRICE=$0.01` with product disabled. Deploy still needs owner approval. |

Merging checked-in staging defaults does **not** authorize apply/deploy.
**Elvis yes is still required** before any `wrangler deploy` / settings
PATCH. This PR alone must not deploy.

**TA-218 / F-02 Gate 2 (offline):** after a CDP **product** settle, the Worker
maps the facilitator receipt into Autopilot settle-evidence wire JSON and can
report it through a **default-off** entitlement client
(`X402_ENTITLEMENT_REPORT_ENABLED=false`; wire via `entitlement-report.ts`
`onAfterSettle`). Autopilot seals grants via `from_facilitator_receipt`.
Ping settles are not reported. Live report enable needs separate Elvis yes
(after paid product settle proof). HMAC shared secret ≠ settlement proof;
no MG `PAYMENT-CONTEXT` mint.

**TA-250 settle identity:** `@x402/core` `SettleResponse` has no `settleId`
field (only `transaction` / `success` / `network` / optional `extra`). When the
facilitator returns a valid EVM settle tx (`0x` + 64 hex), the mapper sets wire
`settle_id` to `tx:{lowercase_hash}` so Autopilot confirmed grants stay
settle_id-keyed (`cdp:{caip2}:settle:…`). Confirmed **requires** that valid tx —
bare or extra-sourced `settleId` alone (or settleId + malformed tx) is **not**
a grant key (AppSec #46 Lead 1: avoids dual `payment_id` vs a later tx-only
report). Malformed/missing tx → `unknown`.

Deploy is safe without secrets. **Elvis must set Cloudflare Worker secrets +
USDC wallet before arming settle.** Live settle is not authorized by deploy
alone. Mainnet requires `X402_MAINNET_OPT_IN=true`.

## Secrets (Worker secrets — never Wrangler vars / never commit)

| Binding                                  | Role                                                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `CDP_API_KEY`                            | CDP API key id (alias `CDP_API_KEY_ID`)                                                                                                      |
| `CDP_API_SECRET`                         | CDP API key secret (alias `CDP_API_KEY_SECRET`)                                                                                              |
| `CDP_FACILITATOR_ENDPOINT`               | Optional; default `https://api.cdp.coinbase.com/platform/v2/x402`                                                                            |
| `PAY_TO_ADDRESS`                         | USDC receiving wallet (`0x…`); alias `X402_PAY_TO`                                                                                           |
| `X402_ENTITLEMENT_INTAKE_URL`            | Autopilot intake URL (required when reporting enabled). https host must be `origin.api.rynocrypto.com` (loopback http for local tests only)  |
| `X402_ENTITLEMENT_SHARED_SECRET`         | Worker→Autopilot HMAC secret (required when reporting enabled; never sent plaintext — timestamp + signature only; aligns with Autopilot #60) |
| `CF_ACCESS_CLIENT_ID`                    | Optional Access service-token Client ID for intake behind Cloudflare Access (`origin.api`). Pair with secret — both or neither               |
| `CF_ACCESS_CLIENT_SECRET`                | Optional Access service-token Client Secret → `CF-Access-Client-Secret`. Required with Client ID for Access-gated intake                     |
| `REGISTRY_GATEWAY_BASE_URL`              | Allowlisted registry gateway base (session forward). Not `ORIGIN_BASE_URL`.                                                                  |
| `REGISTRY_GATEWAY` (service binding)     | Optional same-account Worker Fetcher for settle-armed registry hops only (TA-345). Default-off; wrangler `service` name is the ops pin.      |
| `KEYCLOAK_TOKEN_URL` / `KEYCLOAK_ISSUER` | Keycloak token/issuer URLs (bindings; do not hardcode host)                                                                                  |
| `X402_IDP_PRIVATE_KEY_MCP`               | PKCS#8 PEM — mint fresh `private_key_jwt` for `x402-worker-mcp` (required for live client-jwt)                                               |
| `X402_IDP_PRIVATE_KEY_AGENT`             | PKCS#8 PEM — mint fresh `private_key_jwt` for `x402-worker-agent`                                                                            |
| `X402_IDP_JWKS_KID_MCP` / `_AGENT`       | Optional JWKS `kid` embedded in assertion header (must match uploaded JWKS)                                                                  |
| `X402_IDP_CLIENT_SECRET_MCP` / `_AGENT`  | Deprecated local/test `client_secret` only — live Keycloak client-jwt rejects secret-only POSTs                                              |
| `X402_IDP_CLIENT_SECRET`                 | Deprecated shared secret — **unused by auth wiring** (no per-kind fallback; AppSec #55 L1); not valid for live client-jwt                    |
| `X402_IDP_CLIENT_ASSERTION*`             | **Deprecated / ignored** — static assertion replay breaks Keycloak 26 single-use `jti`                                                       |
| `X402_SESSION_SIGNING_KEY`               | HMAC key for Layer B session JWTs (required to arm paid session path)                                                                        |
| `X402_PAYMENT_CONTEXT_SIGNING_KEY`       | HMAC key for signed payer/settle upstream header (not Layer B; required to arm paid session path — fail-closed if missing; never unsigned)   |

## Registry session sale (MVP)

See [`docs/adr/ADR-x402-registry-gateway-mvp.md`](./adr/ADR-x402-registry-gateway-mvp.md).

When CDP Path B is armed and a price-table row is explicitly `enabled`
(or `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true` overlays the checked-in
`btc-insights` row), `POST /v1/paid/{mcp|agent}/:slug` can sell a
**per-session** entitlement (time window + call cap + rate limit) and forward
to the private mcp-gateway-registry gateway via allowlisted
**`REGISTRY_GATEWAY_BASE_URL`** (never caller-supplied; **`ORIGIN_BASE_URL`
stays forbidden**). The checked-in `paid-routes.json` keeps every row
`enabled=false`. Staging runtime enablement also requires the Sepolia + CDP
pin (`X402_NETWORK=eip155:84532` and `X402_SETTLE_MODE=cdp`). Checked-in
production pins `X402_SETTLE_MODE=cdp`, `X402_MAINNET_OPT_IN=true`, and the
paid MCP flags so a deploy of that env does not disarm the live route.
While session settle is off, the Worker uses a **challenge-only** payment
gate (unpaid session-opening → **402**, no verify/settle). When
`X402_PAID_MCP_SESSION_SETTLE_ENABLED=true` with CDP secrets, session-opening
`tools/call` uses CDP Path B verify+settle (`tx:{hash}` settle_ref) and can
report Autopilot entitlement via `onGrantCreated` when
`X402_ENTITLEMENT_REPORT_ENABLED=true`.

**Pricing:** `$0.01` USDC (10000 atomic) buys a 1-hour session of 10 tool
calls (`$0.001` per call). The opening `tools/call` counts as call 1. The
11th call in that session returns **402**. The session price stays `$0.01`
so it remains Exact-distinct from diagnostic ping (`$0.001`).

**MCP Accept:** clients may send `Accept: application/json, text/event-stream`,
`application/json`, `application/*`, `*/*`, or omit Accept. The Worker always
replies with `Content-Type: application/json` (upstream SSE is converted to
JSON). A request that offers no JSON-compatible type returns **406**.

**Free MCP methods** (`initialize`, `ping`, `tools/list`,
`notifications/initialized`) are answered locally. They stay rate-limited
(60/min) and still require `Mcp-Method` to match the JSON-RPC method. They
are never proxied upstream with the shared Keycloak credential.
`initialize` returns the negotiated `protocolVersion`, `capabilities`
`{tools:{}}`, and `serverInfo`, and does not set `Mcp-Session-Id`. `ping`
returns `{}`. `notifications/initialized` returns **202** with an empty body.
`tools/list` returns the checked-in btc-insights snapshot filtered to
`allowedTools`. Only `tools/call` stays payment-gated.

Base mainnet session challenge/settle opens only when
`X402_MAINNET_OPT_IN=true` (same gate as product / `resolveCdpConfig`); the
overlay pins session Exact to `$0.01` (10_000 atomic USDC) on mainnet. Diagnostic
ping stays Exact-distinct at `$0.001` when Path B is armed.

**Gate 2 arming — Exact price collision:** Exact EVM authorizations bind
amount+payTo, not resource URL. Session settle fail-closes (**503**) when the
session row shares an Exact USD amount with any other Path B settle SKU:

- **Diagnostic ping** (`X402_PRICE`, always settle-registered when Path B is
  armed) — keep at `$0.001` (staging and mainnet Path B).
- **HTTP product** (`X402_PRODUCT_PRICE`) when product dual flags are on —
  product is `$0.01`, same Exact as `btc-insights` session — do not arm product
  settle beside session settle.

Before enabling `X402_PAID_MCP_SESSION_SETTLE_ENABLED`, keep ping Exact-distinct
from session (`$0.01` / 10000 atomic). Path-only `resource.url` is rejected;
clients must echo the absolute server-authored session resource URL.

**Layer A:** Keycloak `client_credentials` as `x402-worker-mcp` /
`x402-worker-agent` (path-scoped `mcp-servers-restricted/*` only; realm/host
bindings — never hardcoded). Auth is **`private_key_jwt`**: the Worker signs a
short-lived RS256 `client_assertion` (unique `jti`) per token request from
`X402_IDP_PRIVATE_KEY_{MCP|AGENT}`. Static assertion replay and shared
`client_secret` are deprecated (Keycloak 26 client-jwt needs
`client_assertion_type`; single-use `jti`). See
[`docs/handoff/x402-registry-ansible.md`](./handoff/x402-registry-ansible.md).

**Layer B:** Worker-signed session JWT (`x402.session:<kind>:<slug>`); never
forwarded upstream. Counters keyed by `jti`. The opening paid `tools/call`
returns the JWT in `X-TerraHash-Session-Token`. That value is a bearer token:
the client sends the same header on every later call in the session. A missing
or invalid token is challenged again with **402**.

**Signed payment-context header (Worker → registry):** envelope fields
`slug`, `payer`, `settle_ref`, `session_exp`, `aud`, `jti`, `sig` (HMAC).
The Worker is the producer (`buildSignedPaymentHeader`). Registry / edge
consumers must verify with `verifySignedPaymentHeader` and:

1. Reject when `session_exp <= now` (clock skew tolerance is a consumer policy).
2. Reject replayed `jti` values via a durable seen-jti store (KV / DO / shared
   cache) with TTL at least through `session_exp`. The helper
   `createJtiReplayGuard` is in-memory only (tests / single-isolate); do not
   treat it as multi-instance production storage.

Defaults keep local and staging settle fail-closed where noted above, and
every new price row `enabled=false`. `apps/edge-gateway` is unchanged in MVP.

### Durable session ledger

| Flag / binding               | Local / staging default | Production checked-in      | Role                                                             |
| ---------------------------- | ----------------------- | -------------------------- | ---------------------------------------------------------------- |
| `X402_SESSION_STORE_BACKEND` | unset → **memory**      | `durable`                  | `memory` (isolate-local) or `durable` (DO-backed `SessionStore`) |
| `SESSION_LEDGER`             | **not declared**        | bound to `SessionLedgerDO` | Durable Object namespace for class `SessionLedgerDO`             |

Production declares migration `session-ledger-v1` with
`new_sqlite_classes: ["SessionLedgerDO"]`. Durable storage is used only when
the backend is `durable` **and** the `SESSION_LEDGER` binding is present.

**Behavior:** Grant idempotency key is `payer\|idem\|kind\|slug\|price`. Counters
are keyed by Layer B `jti`. Revoke is supported. When
`X402_SESSION_STORE_BACKEND=durable` but `SESSION_LEDGER` is missing or RPC
fails, paid session paths **fail closed** (503). Free MCP methods never touch
the store and stay unaffected.

**Registry Accept rewrite:** the public Worker returns **406** when the client
Accept offers no JSON-compatible type. Combined
`Accept: application/json, text/event-stream` is accepted. Before registry
forward, the Worker
sets `Accept: application/json, text/event-stream` so FastMCP Streamable HTTP
(btc-insights) does not answer `406 Not Acceptable` after a successful CDP
settle. If the registry still replies with `text/event-stream` /
`application/x-ndjson`, the Worker **fail-closes** to JSON `502 upstream_error`
(and cancels the upstream body) instead of proxying SSE to the public client.
After a grant exists (new settle or Layer B reuse), any registry/MCP non-2xx
is normalized to HTTP `502` with `X-TerraHash-Session-Token` and JSON
`session_issued: true` (no `upstream_status` echo). Intake failure remains
`503 entitlement_ledger_unavailable` **without** `session_issued` /
`X-TerraHash-Session-Token` (AppSec: Autopilot ledger miss must not look
like a usable paid session). The fail-closed path logs
`event=entitlement_report_fail request_id=… reason=… session_grant_durable=true|false`
with Worker-authored reason codes only (no remote intake body text).
`session_grant_durable=true` only when the SessionStore is DO-backed
(`DurableSessionStore`); isolate memory defaults to `false` because a
cross-isolate paydigest replay may miss the grant and re-enter settle.
When durable is armed, recovery is paydigest / same Payment-Signature
replay after intake is healthy — no re-settle.

**Paid-before-fail-closed (Q5 / AppSec):** Entitlement intake still runs
**after** CDP settle + session grant put. A `rejected` / transport fail
returns `503 entitlement_ledger_unavailable` **without** delivering MCP
(AppSec G6: do not advertise Layer B while Autopilot ledger rejected).
That means a buyer can pay on-chain and still see 503 if Autopilot Exact
SKU allowlists reject the evidence (e.g. session `10000` atomic while
nexus only expected ping `1000`). Mitigations: (1) keep Autopilot
`AUTOPILOT_CDP_EXPECTED_*` allowlists aligned with live Worker SKUs
(comma-separated amounts/networks/pay_tos); (2) recover via paydigest
replay once intake is healthy (no new EIP-3009); (3) **refund / free
retry / credit is Elvis-only** — agents must not INITIATE a second pay
or self-authorize make-good. Soft-issuing `session_issued` on entitlement
503 remains AppSec+Elvis gated (see Project
`gate2-g6-entitlement-503-appsec-decision.md`).

**Post-#86 / #87 AppSec follow-up (unit/mocks only):** On `forceRefresh`
remint failure, paid opening reuses this request's already-validated probe
token (no extra Keycloak POST). Session reuse peeks the isolate cache only —
never a second network mint on the fallback path — and fail-closes paid
`502` + session JWT when the cache is empty. IdP mint failure is pre-send:
the reserved buyer call/rate unit is **released** (AppSec #87 Lead 1). A
separate remint limiter reserves **per-`jti`** capacity synchronously before
buyer increment / IdP await on **every** paid session-reuse hop and on
post-settle MCP remint (`sessionRateLimit`). The isolate-wide ceiling
(32 / 60s) attaches **only after** a successful buyer `increment` (AppSec #87
B1 — uncharged `402` waits must not hold the shared global stamp and starve
other tenants). When global attach fails after charge, the buyer unit is
released and the client sees `429 idp_remint_rate_limited`. Failed
forceRefresh counts even when cache/probe fallback still forwards
(intentional backpressure; a following reuse may `429` briefly while cache
remains usable). Clean IdP success releases the slot. Per-`jti` remint
reserve still runs before buyer increment so an exhausted per-session remint
window returns `429` without charging. Probe fallback requires an unexpired
probe token (same skew as cache peek); otherwise paid `502` + sessionJwt and
the buyer unit is released. When buyer `increment` returns `402`, the
per-`jti` remint stamp is released (global was never attached) — a rate-limit
burst may therefore shed as `402` rather than remint `429` (info). Lows/info
notes: global stamps can remain full for up to 60s after a real remint
outage; registry reject storms still remint until per-jti/global fire; `403`
evicts the shared isolate bearer (other concurrent hops remint); a newly
settled opener can see `429`+session when the global window is already full;
expiry skew uses handler-start `nowMs`. Registry/upstream `401` or `403`
clears the isolate Keycloak cache so the next hop remints (Lead 2), including
when MCP session prime normalizes a registry auth reject to Worker `502`
(`onBearerRejected` before the status rewrite). These IdP release/remint
rules apply on any paid `forwardWithKeycloak` hop (not only MCP `tools/call`
forceRefresh). Agent registry hops use
Worker-authored `A2A-Version: 0.3` (Autopilot protocol-lock A2A 0.3.0) —
client `A2A-Version` / `a2a+json` Accept are stripped, not forwarded.
Outbound `Connection` / `Keep-Alive` remain ignored by the Workers runtime.
**TA-345 (MCP prime transport isolation):** when
`X402_PAID_MCP_SESSION_SETTLE_ENABLED` arms CDP session settle, the Worker
**fail-closes** (paid path `404`) unless **normalized** Keycloak token
hostname ≠ `REGISTRY_GATEWAY_BASE_URL` hostname **or** an optional
`REGISTRY_GATEWAY` same-account Worker Fetcher is present. Hostname compare
strips trailing dots and treats `localhost` / `127.0.0.1` / `::1` as one
loopback identity. Registry hops (MCP prime / tools/call / DELETE) use the
Fetcher **only while settle is armed**; mint-smoke never injects it.
Outbound Fetcher URLs must still match the allowlisted registry base host.
Keycloak keeps the public token URL. There is **no** TypeError initialize
retry (AppSec C1). Mint-smoke (settle flag off) is unchanged and may still
share a hostname. Ops must set a distinct registry hostname and/or binding
before re-arming settle — this doc does not authorize DNS/Tunnel/wrangler
apply. `apps/edge-gateway` is **not** refreshed by this path — Phase 2
handoff still applies
(`docs/handoff/x402-registry-phase2-edge-gateway.md`).

**TA-345 ops levers (default-off — Elvis yes required before apply):**

1. **Hostname split (preferred for a non-Worker registry origin):** set
   `REGISTRY_GATEWAY_BASE_URL` to a host distinct from `KEYCLOAK_TOKEN_URL`
   (Tunnel/DNS). Loopback aliases alone are not isolation.
2. **Same-account Worker service binding (optional, settle-armed only):**
   wrangler `services[].service` must name another Worker in the **same
   Cloudflare account**. Staging pins
   `terrahash-registry-gateway-proxy-staging`
   (`apps/registry-gateway-proxy`) which rebuilds the allowlisted
   `mcp-gateway.rynocrypto.com` URL after the binding hop (service bindings
   may rewrite the Request hostname). The proxy is default-deny: path must
   be under `/registry/`, methods are limited to GET/HEAD/POST/DELETE, and
   only an explicit header allowlist is forwarded (Cookie / `cf-access-*` /
   Host never pass). Registry-proxy observability: persisted **console**
   logs may be on (`enabled` + `persist`) for hop status/`x-request-id`
   diagnosis; keep **`invocation_logs=false`** so Workers Observability
   does not store request headers (`X-TerraHash-Payment-Context`,
   `mcp-session-id`). App code never logs Authorization/body/Payment-Context.

**Gate 2 Q5 paid MCP hardening (session Path B):** for `kind=mcp`,
`tools/call` requires a configured non-empty `allowedTools` list and a
matching `params.name` before any 402 (missing allowlist fails closed).
Prefer a real allowlisted tool for paid verify (e.g.
`get_network_hashrate` with `{"sma":"30D","span":"1M"}`) — never bare
`{"method":"tools/call"}` without `params.name`. Armed Exact flow is
**verify → registry hop → settle on 2xx** (no charge on registry 403).
Settle failure after a 2xx hop returns the payment error (cancels the
unpaid upstream body). Upstream authz deny maps to **424**
`registry_forbidden` (not 502). Residual settle-without-delivery on the
**deferred-settle opening** path may write a `paid_undelivered` ledger
mark; session-reuse does not re-post under the same `settle_id`. MCP
session DELETE **405** is treated as successful teardown.
That script name is the ops identity pin. HTTP service bindings
**cannot** target an arbitrary external hostname or URL — use hostname
split for non-Worker registry origins. Production remains unbound until
Elvis yes.

```jsonc
{
  // Staging pin — same-account Worker script (ops identity pin).
  // Not a hostname/URL. Unused while X402_PAID_MCP_SESSION_SETTLE_ENABLED=false.
  "services": [
    {
      "binding": "REGISTRY_GATEWAY",
      "service": "terrahash-registry-gateway-proxy-staging",
    },
  ],
}
```

**Production binding:** checked-in production wrangler already declares the
snippet below. Staging stays on isolate memory unless an owner later enables
the same binding there. This doc does not authorize deploy.

1. Production env uses:

```jsonc
{
  "vars": {
    "X402_SESSION_STORE_BACKEND": "durable",
  },
  "durable_objects": {
    "bindings": [
      {
        "name": "SESSION_LEDGER",
        "class_name": "SessionLedgerDO",
      },
    ],
  },
  "migrations": [
    {
      "tag": "session-ledger-v1",
      "new_sqlite_classes": ["SessionLedgerDO"],
    },
  ],
}
```

2. Ensure `SessionLedgerDO` remains exported from `apps/x402-gateway/src/index.ts`.
3. Deploy only with separate founder/Elvis approval. Local Vitest uses an
   in-memory DO/KV shim — no account credentials required.

**SSOT vs advisory:** Autopilot `packages/entitlement` remains the entitlement
**source of truth**. The Worker durable store is the edge **enforcement cache**
for Layer B caps/rate. The existing entitlement-report client
(`X402_ENTITLEMENT_REPORT_ENABLED`, `entitlement-report.ts`) is **advisory
sync** into Autopilot intake after settle/grant — not a second ledger. When
reporting is enabled and intake fails, grant create still fail-closes.

## What this Worker is not

- Not a homemade on-chain facilitator (verify/settle stay on CDP)
- Not an open / caller-directed origin proxy (`ORIGIN_BASE_URL` is forbidden;
  registry forward uses allowlisted `REGISTRY_GATEWAY_BASE_URL` only — see ADR)
- Not Autopilot `api` / `mcp` / `a2a` / `insights` / `origin.api`
- Not the site reverse-proxy for `rynocrypto.com` / `www`
- Not an MG `PAYMENT-CONTEXT` mint (Path B does not replace Autopilot origin MG trust)
- Not proof of Bazaar indexing or retail Coinbase MCP curated acceptance

## Related docs

- [`docs/runbooks/x402-cutover.md`](./runbooks/x402-cutover.md)
- [`docs/runbooks/x402-public-hostname.md`](./runbooks/x402-public-hostname.md)
- [`docs/runbooks/x402-opt-in-verification.md`](./runbooks/x402-opt-in-verification.md)
- [`docs/x402-bazaar-discovery.md`](./x402-bazaar-discovery.md)
- [`docs/x402-retail-coinbase-mcp-admission.md`](./x402-retail-coinbase-mcp-admission.md)

## Wrangler names

| Env             | Worker script name                  | Account                            |
| --------------- | ----------------------------------- | ---------------------------------- |
| local (default) | `terrahash-x402-gateway-local`      | none / dry-run                     |
| staging         | `terrahash-x402-gateway-staging`    | `e6537b26b3f9444de8e670aa4442fd6e` |
| production      | `terrahash-x402-gateway-production` | `e6537b26b3f9444de8e670aa4442fd6e` |

Staging/production set `workers_dev: true` so operators keep
`*.elvis-nuno.workers.dev`. Production also declares a Workers custom-domain
route for canonical `x402.rynocrypto.com` (apply gated — see
[`docs/runbooks/x402-public-hostname.md`](./runbooks/x402-public-hostname.md)).

## Local commands

```sh
npm ci
npm run test -w @terrahash/x402-gateway
npm run build -w @terrahash/x402-gateway
npm run deploy -w @terrahash/x402-gateway -- --env production
```
