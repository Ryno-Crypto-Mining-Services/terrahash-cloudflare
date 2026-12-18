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

| Concern                                                                                       | Owner                                                                              |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Interim 402 / verify / settle on `x402.rynocrypto.com` (canonical; legacy `terrahash-x402.*`) | **CDP Path B** — this Worker as resource server; Coinbase CDP hosted facilitator   |
| Bazaar discovery metadata                                                                     | Paid MCP btc-insights (and the product route when armed). Diagnostic ping omits it |
| Future zone 402 / settle / `PAYMENT-CONTEXT` mint                                             | Cloudflare **Monetization Gateway** (Path A) — not this Worker                     |
| Autopilot paid invoke + origin auth                                                           | `apps/edge-gateway` → nexus origin                                                 |
| Entitlement ledger                                                                            | Autopilot `packages/entitlement`                                                   |
| Free health                                                                                   | `GET /healthz`                                                                     |
| SealKeeper discovery (unauthenticated)                                                        | `GET /.well-known/x402`, `GET /openapi.json`                                       |

**SealKeeper price publish:** `GET /.well-known/x402` lists enabled paid
endpoints on this host with Exact `accepts` (`amount` + `maxAmountRequired`,
CAIP-2 `network`, USDC `asset`, `payTo`) derived from the same env/price-table
overlays as live 402 challenges. Paid MCP `btc-insights` is published under
both `GET` and `POST` (SealKeeper probes both). Optional Wrangler var
`X402_OWNERSHIP_PROOFS` (non-secret; comma-separated or JSON array of `0x` +
130-hex EIP-191 `personal_sign` signatures over the origin) adds
`ownershipProofs` when set; omit/empty keeps the field absent.
`GET /openapi.json` is OpenAPI 3.1.0 with `x-payment-info.price`
(`mode: fixed`, USD amount string, `currency: USD`) on both MCP operations.

## Modes

| `X402_SETTLE_MODE`        | Secrets / flags                      | Behavior                                                                                                        |
| ------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `stub` (Wrangler default) | any                                  | Health only; paid paths `404`; **no settle**                                                                    |
| `cdp`                     | incomplete / mainnet without opt-in  | `/v1/paid/ping` → `503`                                                                                         |
| `cdp`                     | complete (testnet or mainnet+opt-in) | `GET /v1/paid/ping` gated by x402 exact USDC via CDP, no Bazaar extension. `*.workers.dev` `/v1/paid/*` → `404` |
| any                       | product dual flags off (default)     | `GET /v1/paid/insights/network-overview` → `≥400` / `503` (no settle registration)                              |
| `cdp`                     | product dual flags on + secrets      | Product route settle-registered at `X402_PRODUCT_PRICE`; live Option B delivery                                 |

Product price is **`X402_PRODUCT_PRICE`** (default `$0.01`, founder-approved
Sepolia intro) and is **distinct** from diagnostic ping **`X402_PRICE`**.
Product settle registration requires **both** `X402_PRODUCT_ENABLED=true` and
`X402_PRODUCT_DELIVERY_READY=true` (TA-221). Public product examples use the
Option B rights-cleared field set only (HI-derived fields forbidden). When open,
the Worker fetches tip height + difficulty from an allowlisted public-chain
explorer and builds the Option B envelope; stale/unavailable → ≥400 so
`@x402/hono` cancels settle (D2).

**Checked-in Wrangler defaults (F-06 / TA-242):**

| Env             | Settle / network / ping               | Product flags   | Paid MCP `btc-insights`                       | Session settle arm                               | Notes                                                                                        |
| --------------- | ------------------------------------- | --------------- | --------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| local (default) | `stub` / `eip155:8453` / `$0.001`     | both `false`    | `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=false`    | `X402_PAID_MCP_SESSION_SETTLE_ENABLED=false`     | Offline / dry-run safe                                                                       |
| **staging**     | **`cdp` / `eip155:84532` / `$0.001`** | **both `true`** | **`X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true`** | **`X402_PAID_MCP_SESSION_SETTLE_ENABLED=false`** | Mint-smoke overlay (402 unpaid); CDP session settle is a separate founder arm (Gate 2)       |
| production      | `cdp` / `eip155:8453` / `$0.005`      | both `false`    | `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true`     | `X402_PAID_MCP_SESSION_SETTLE_ENABLED=true`      | Live Path B pin (`MAINNET_OPT_IN=true`); product settle stays off; durable session ledger on |

Checked-in local, staging, and production set
`X402_MCP_EVENT_STREAM_CHALLENGE_200=false`. That flag leaves the default
unpaid `tools/call` challenge on HTTP 402. It does not change session
price or the paid tool allowlist.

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

| Binding                                  | Role                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CDP_API_KEY`                            | CDP API key id (alias `CDP_API_KEY_ID`)                                                                                                                                                                 |
| `CDP_API_SECRET`                         | CDP API key secret (alias `CDP_API_KEY_SECRET`)                                                                                                                                                         |
| `CDP_FACILITATOR_ENDPOINT`               | Optional; default `https://api.cdp.coinbase.com/platform/v2/x402`                                                                                                                                       |
| `PAY_TO_ADDRESS`                         | USDC receiving wallet (`0x…`); alias `X402_PAY_TO`                                                                                                                                                      |
| `X402_ENTITLEMENT_INTAKE_URL`            | Autopilot intake URL (required when reporting enabled). https host must be `origin.api.rynocrypto.com` (loopback http for local tests only)                                                             |
| `X402_ENTITLEMENT_SHARED_SECRET`         | Worker→Autopilot HMAC secret (required when reporting enabled; never sent plaintext — timestamp + signature only; aligns with Autopilot #60)                                                            |
| `CF_ACCESS_CLIENT_ID`                    | Optional Access service-token Client ID for intake behind Cloudflare Access (`origin.api`). Pair with secret — both or neither                                                                          |
| `CF_ACCESS_CLIENT_SECRET`                | Optional Access service-token Client Secret → `CF-Access-Client-Secret`. Required with Client ID for Access-gated intake                                                                                |
| `REGISTRY_GATEWAY_BASE_URL`              | Allowlisted registry gateway base (session forward). Not `ORIGIN_BASE_URL`.                                                                                                                             |
| `REGISTRY_GATEWAY` (service binding)     | Same-account Worker Fetcher for settle-armed registry hops only (TA-345). Staging/production wrangler pin it; default/local omit it. `service` name is the ops pin. First apply remains approval-gated. |
| `KEYCLOAK_TOKEN_URL` / `KEYCLOAK_ISSUER` | Keycloak token/issuer URLs (bindings; do not hardcode host)                                                                                                                                             |
| `X402_IDP_PRIVATE_KEY_MCP`               | PKCS#8 PEM — mint fresh `private_key_jwt` for `x402-worker-mcp` (required for live client-jwt)                                                                                                          |
| `X402_IDP_PRIVATE_KEY_AGENT`             | PKCS#8 PEM — mint fresh `private_key_jwt` for `x402-worker-agent`                                                                                                                                       |
| `X402_IDP_JWKS_KID_MCP` / `_AGENT`       | Optional JWKS `kid` embedded in assertion header (must match uploaded JWKS)                                                                                                                             |
| `X402_IDP_CLIENT_SECRET_MCP` / `_AGENT`  | Deprecated local/test `client_secret` only — live Keycloak client-jwt rejects secret-only POSTs                                                                                                         |
| `X402_IDP_CLIENT_SECRET`                 | Deprecated shared secret — **unused by auth wiring** (no per-kind fallback; AppSec #55 L1); not valid for live client-jwt                                                                               |
| `X402_IDP_CLIENT_ASSERTION*`             | **Deprecated / ignored** — static assertion replay breaks Keycloak 26 single-use `jti`                                                                                                                  |
| `X402_SESSION_SIGNING_KEY`               | HMAC key for Layer B session JWTs (required to arm paid session path)                                                                                                                                   |
| `X402_PAYMENT_CONTEXT_SIGNING_KEY`       | HMAC key for signed payer/settle upstream header (not Layer B; required to arm paid session path — fail-closed if missing; never unsigned)                                                              |

## Registry session sale (MVP)

See [`docs/adr/ADR-x402-registry-gateway-mvp.md`](./adr/ADR-x402-registry-gateway-mvp.md).

When CDP Path B is armed and a price-table row is explicitly `enabled`
(or staging opt-in `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true` overlays the
checked-in `btc-insights` row), `POST /v1/paid/{mcp|agent}/:slug` can sell a
**per-session** entitlement (time window + call cap + rate limit) and forward
to the private mcp-gateway-registry gateway via allowlisted
**`REGISTRY_GATEWAY_BASE_URL`** (never caller-supplied; **`ORIGIN_BASE_URL`
stays forbidden**). The checked-in `paid-routes.json` keeps every row
`enabled=false`. Runtime overlay still requires CDP settle mode plus either
Sepolia or mainnet with `X402_MAINNET_OPT_IN=true`. Production wrangler pins
those live flags so a deploy cannot reset the paid route to stub. Staging may
leave `X402_PAID_MCP_SESSION_SETTLE_ENABLED` off (challenge-only 402 after
IdP mint). When session settle is armed with CDP secrets, session-opening
`tools/call` uses CDP Path B verify+settle (`tx:{hash}` settle_ref) and can
report Autopilot entitlement via `onGrantCreated` when
`X402_ENTITLEMENT_REPORT_ENABLED=true`.

**Pricing and metering:** `$0.005` USDC (5_000 atomic) per `tools/call`.
Each paid call requires its own Exact payment. A dispatched tools/call that
returns a JSON-RPC validation or upstream-unavailable error does not settle
that payment; every other dispatched call settles its own payment. There is
no session token, call cap, or session ledger debit. Replaying a spent
paydigest returns 402 with `reason: payment_already_used` and does not
forward again. Invalid arguments are rejected with HTTP 400 JSON-RPC
`-32602` before payment, so they never settle. Do **not** lower the Exact
amount to `$0.001` on staging — that collides with diagnostic ping under the
unique-amount guard. Staging product settle at `$0.01` stays distinct from
paid MCP.

**Free handshake:** overlay (`allowFreeForward=false`) never proxies unpaid
`initialize` / `tools/list` / `ping` / `notifications/initialized` to the
registry with the shared Keycloak credential (TA-303). Those methods are
answered locally as JSON (`tools/list` publishes each allowlisted tool's
real `inputSchema`, `outputSchema`, and description from
`config/btc-insights-tools.json`). Only `tools/call` is payment-gated. Stock MCP clients send
`Accept: application/json, text/event-stream`; the Worker accepts that
combined header (and `application/json` / `application/*` / `*/*` / absent)
and always replies `Content-Type: application/json`. SSE-only Accept is
**406**. Base mainnet paid MCP challenge/settle opens only when
`X402_MAINNET_OPT_IN=true`; the overlay pins Exact to `$0.005`
(5_000 atomic USDC). Staging keeps diagnostic ping Exact-distinct at `$0.001`;
production wrangler pins `X402_PRICE` / `X402_PRODUCT_PRICE` to `$0.005`
with product settle fail-closed.

**Gate 2 arming — Exact price collision:** Exact EVM authorizations bind
amount+payTo, not resource URL. Paid MCP settle fail-closes (**503**) when the
btc-insights row shares an Exact USD amount with any other Path B settle SKU:

- **Diagnostic ping** (`X402_PRICE`, always settle-registered when Path B is
  armed) — staging keeps `$0.001`; production pins `$0.005`.
- **HTTP product** (`X402_PRODUCT_PRICE`) when product dual flags are on —
  staging product is `$0.01`; production pins `$0.005` with product flags off.

Before enabling `X402_PAID_MCP_SESSION_SETTLE_ENABLED` on staging, keep ping
Exact-distinct from paid MCP (`$0.005` / 5000 atomic). Clients should echo the
`PAYMENT-REQUIRED` `resource.url`. With no `?tool=` that URL is the request
origin plus `/v1/paid/mcp/btc-insights` and the bazaar block is HTTP POST
JSON. With `?tool=<toolName>` the URL includes that query and the block is
the per-tool MCP entry; a payment for one tool's `?tool=` resource cannot
pay another tool. Legacy `mcp://tool/<toolName>` and an in-flight
`#<toolName>` URL are still accepted on that same condition. The gateway
also accepts the absolute HTTP URL with no query and no fragment
for any allowlisted tool on the path. The bare path still serves
`initialize` and `tools/list`. Path-only `resource.url` is rejected. The
facilitator `EXTENSION-RESPONSES` header is logged after settle and is not
copied onto the buyer response.

**Layer A:** Keycloak `client_credentials` as `x402-worker-mcp` /
`x402-worker-agent` (path-scoped `mcp-servers-restricted/*` only; realm/host
bindings — never hardcoded). Auth is **`private_key_jwt`**: the Worker signs a
short-lived RS256 `client_assertion` (unique `jti`) per token request from
`X402_IDP_PRIVATE_KEY_{MCP|AGENT}`. Static assertion replay and shared
`client_secret` are deprecated (Keycloak 26 client-jwt needs
`client_assertion_type`; single-use `jti`). See
[`docs/handoff/x402-registry-ansible.md`](./handoff/x402-registry-ansible.md).

**Layer B (retired on the request path):** The Worker no longer mints or
accepts `X-TerraHash-Session-Token` for paid MCP. Each `tools/call` needs a
fresh Exact payment. `X-TerraHash-Session-Token` is ignored if present.
Do not treat any leftover JWT as an MCP `Mcp-Session-Id` (that header is
stripped both ways). The `SESSION_LEDGER` Durable Object binding and
`session-ledger-v1` migration remain in wrangler for deploy safety; the
request path does not debit the ledger. Do not delete the migration or
class on the next deploy.

### Paid call errors

Unpaid or spent-payment `tools/call` challenges with HTTP 402
`payment_required`. A spent paydigest returns `reason: payment_already_used`.
Leftover Layer B tokens are ignored and challenge like unpaid requests.

| Situation                                                            | HTTP    | Body                                                                                                                     | `PAYMENT-REQUIRED`                                                |
| -------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Valid signature, unexpired token, no ledger grant                    | **401** | `{"error":"session_unknown","calls_remaining":0,"expires_at":<token exp ISO 8601>}`                                      | no                                                                |
| Valid token, grant revoked                                           | **401** | `{"error":"session_revoked","calls_remaining":0,"expires_at":<token or grant exp ISO 8601>}`                             | no                                                                |
| Same paydigest replay after revoke                                   | **401** | `session_revoked` (as above)                                                                                             | no                                                                |
| Valid signature, unexpired token, JWT or grant `price` ≠ current row | **409** | `{"error":"session_price_mismatch","calls_remaining":0,"expires_at":<token exp ISO 8601>}`                               | no                                                                |
| Expired Layer B token                                                | **402** | `payment_required` + `"reason":"session_expired"` + `accepts` / `session`                                                | no on this handler path (CDP unpaid probes still send the header) |
| Invalid signature / malformed / wrong slug                           | **402** | `payment_required` + `"reason":"session_invalid"`                                                                        | no on this handler path                                           |
| Call cap reached before the hour ends                                | **402** | `payment_required` + `"reason":"session_call_cap_reached"`                                                               | no on this handler path                                           |
| Per-minute session rate limit                                        | **429** | `{"error":"session_rate_limited"}` + `Retry-After` (seconds)                                                             | no                                                                |
| Durable session ledger unreachable                                   | **503** | `{"error":"session_ledger_unavailable",...}`                                                                             | no                                                                |
| Unpaid / no session (CDP or challenge-only gate)                     | **402** | `payment_required` + `accepts` / `session`, except armed CDP `btc-insights` `tools/call` (JSON-RPC `result` only; below) | yes when CDP challenge is armed                                   |

Unpaid `btc-insights` `tools/call`, when the CDP challenge is armed,
is the exception. The default HTTP status is **402**. `PAYMENT-REQUIRED`
stays on the header, and the body is only `{ jsonrpc, id, result }`:
`result.isError` is true, `structuredContent` equals the decoded header,
and `content[0].text` is that object as JSON. That body has no sibling
`error`, `accepts`, `resource`, `extensions`, or `session`.

Official MCP SDKs treat a non-2xx response as a transport error and do
not surface that tool result. A generic client opts into the **same
body** on HTTP **200** with request header `X-X402-MCP-Result: 200` or
query `?challenge=mcp` (exact value `mcp`). That query may stand alone
or sit beside the tool as `?tool=<name>&challenge=mcp` or
`?challenge=mcp&tool=<name>`. The `PAYMENT-REQUIRED` resource URL is the
bare session URL when `?tool=` is absent, and `?tool=<name>` when that
query is present. The header stays on the 200 response, so a client
that understands x402 can still pay. The
opt-in applies to this tools/call tool-result challenge. Empty POST,
GET, HEAD, and other RPC methods stay **402** with `payment_required`
plus `accepts` / `session`.

A request that carries `PAYMENT-SIGNATURE`, `X-PAYMENT`, or
`X-Mock-Payment` stays on HTTP **402** even when the opt-in header or
query is present. `PAYMENT-RESPONSE` is a settle receipt, not a payment
attempt, and does not force this rule.

`X402_MCP_EVENT_STREAM_CHALLENGE_200` is `false` in every checked-in
Wrangler env. When an operator sets it `true`, an unpaid tools/call
whose `Accept` includes `text/event-stream` at q > 0 uses the HTTP 200
tool result as well. Stock
`Accept: application/json, text/event-stream` stays **402** while the
flag is false. `text/event-stream;q=0` does not count. A payment header
still forces **402**.

Challenge-only gates, which send no `PAYMENT-REQUIRED` header, keep
their existing body and status. Unpaid requests that are not
`tools/call` still return `payment_required` plus `accepts` / `session`.

Call-cap 402 does **not** charge a further call. A **new** `PAYMENT-SIGNATURE`
(new paydigest) after exhaustion opens a fresh grant even if the old Layer B
token is still presented. Replaying the exhausted paydigest does not remint
or settle again. Rate-limit 429 does **not** consume a call unit.

Successful paid 2xx responses also include:

| Header                                | Meaning                                        |
| ------------------------------------- | ---------------------------------------------- |
| `X-TerraHash-Session-Token`           | Layer B JWT for later hops                     |
| `X-TerraHash-Session-Calls-Remaining` | `callCap - callCount` after this hop’s reserve |
| `X-TerraHash-Session-Expires-At`      | Grant expiry, ISO 8601 UTC                     |

**Signed payment-context header (Worker → registry):** envelope fields
`slug`, `payer`, `settle_ref`, `session_exp`, `aud`, `jti`, `sig` (HMAC).
The Worker is the producer (`buildSignedPaymentHeader`). Registry / edge
consumers must verify with `verifySignedPaymentHeader` and:

1. Reject when `session_exp <= now` (clock skew tolerance is a consumer policy).
2. Reject replayed `jti` values via a durable seen-jti store (KV / DO / shared
   cache) with TTL at least through `session_exp`. The helper
   `createJtiReplayGuard` is in-memory only (tests / single-isolate); do not
   treat it as multi-instance production storage.

Defaults keep the **local** wrangler env stubbed and every new price row
`enabled=false`. Production wrangler pins the live CDP/mainnet paid-MCP arm
plus the durable session ledger so a config-keyed deploy cannot disarm the
sale. `apps/edge-gateway` is unchanged in MVP.

### Durable session ledger

| Flag / binding               | Checked-in wrangler                                                    | Role                                                             |
| ---------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `X402_SESSION_STORE_BACKEND` | local/staging unset → **memory**; **production = `durable`**           | `memory` (isolate-local) or `durable` (DO-backed `SessionStore`) |
| `SESSION_LEDGER`             | local/staging **not declared**; **production binds `SessionLedgerDO`** | Durable Object namespace for class `SessionLedgerDO`             |

**Behavior:** Grant idempotency key is `payer\|idem\|kind\|slug\|price`. Counters
are keyed by Layer B `jti`. Revoke is supported. When
`X402_SESSION_STORE_BACKEND=durable` but `SESSION_LEDGER` is missing or RPC
fails, paid session paths **fail closed** (503). Free MCP methods never touch
the store and stay unaffected.

**Registry Accept rewrite:** the public Worker accepts combined
`application/json, text/event-stream` (stock MCP streamable-HTTP) and
JSON-only / wildcard Accept; SSE-only is **406** (`not_acceptable`). Before
registry forward, the Worker sets
`Accept: application/json, text/event-stream` so FastMCP Streamable HTTP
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
SKU allowlists reject the evidence (e.g. per-call paid MCP `5000` atomic
while nexus `AUTOPILOT_CDP_EXPECTED_AMOUNT` still allows only `1000,10000`).
Mitigations: (1) keep Autopilot `AUTOPILOT_CDP_EXPECTED_*` allowlists
aligned with live Worker SKUs (comma-separated amounts/networks/pay_tos;
include `5000` when Path B quotes `$0.005`); (2) recover via paydigest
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
the buyer unit is released. When buyer `increment` fails with call cap, the per-`jti` remint stamp is
released (global was never attached) and the client sees `402` with
`reason: session_call_cap_reached`. A per-minute session rate-limit fails as
`429 session_rate_limited` with `Retry-After` and does not charge a call.
IdP remint exhaustion remains `429 idp_remint_rate_limited` (info). Lows/info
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
   `terrahash-registry-gateway-proxy-staging`; production pins
   `terrahash-registry-gateway-proxy-production`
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
   The x402 gateway itself (default, staging, and production) also sets
   **`invocation_logs=false`** while leaving persisted console logs on.
   Workers Logs otherwise store every request header, and the automatic
   redaction list does not cover `Payment-Signature` or `X-Payment`.
   CDP `/verify` and `/settle` HTTP errors are logged as
   `event=facilitator_http_error` with status and a redacted body.
   That log matches only `https://api.cdp.coinbase.com/platform/v2/x402/verify`
   and `/settle`. It keeps allowlisted error fields from a declared body of
   at most 4096 bytes and omits unstructured, oversized, or unread bodies.
   The bare-URL 402 keeps the full catalog description and `params.name`
   enum. The facilitator copy of `paymentPayload.resource.description` is
   capped at 500 characters, which is CDP's `x402V2PaymentPayload` limit.
   A longer description is HTTP 400 `invalid_request` before signature checks.

**Gate 2 Q5 paid MCP hardening (session Path B):** for `kind=mcp`,
`tools/call` requires a configured non-empty `allowedTools` list and a
matching `params.name` before any 402 (missing allowlist fails closed).
Prefer a real allowlisted tool for paid verify (e.g.
`get_pool_hashrate` with `{"currency_type":"BTC"}`) — never bare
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
split for non-Worker registry origins. Production wrangler now pins
`REGISTRY_GATEWAY` → `terrahash-registry-gateway-proxy-production` (same
allowlisted host as `KEYCLOAK_TOKEN_URL`, so settle-armed isolation uses
the Fetcher). Live already has this binding; the pin keeps a deploy from
dropping it. **Elvis yes is still required** before the first wrangler
apply.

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

```jsonc
{
  // Production pin — matches live terrahash-x402-gateway-production.
  // Same-account Worker script (ops identity pin), not a hostname/URL.
  // First apply remains approval-gated; this doc does not authorize deploy.
  "services": [
    {
      "binding": "REGISTRY_GATEWAY",
      "service": "terrahash-registry-gateway-proxy-production",
    },
  ],
}
```

**How to enable (Elvis yes only — this doc does not authorize deploy):**

Production wrangler already pins the durable binding, sqlite migration
(`session-ledger-v1` / `new_sqlite_classes: ["SessionLedgerDO"]`), and
`X402_SESSION_STORE_BACKEND=durable`. The first authorized production
deploy creates the Durable Object. Missing binding or RPC still **fail
closes** paid paths (503). Staging/local stay memory unless the same
block is added there:

1. Staging (optional) — do **not** copy into the default local env without
   explicit approval:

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

2. Ensure `SessionLedgerDO` remains exported from `apps/x402-gateway/src/index.ts`
   and continues to extend `DurableObject` from `cloudflare:workers`.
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
`*.elvis-nuno.workers.dev` for `/healthz`. `/v1/paid/*` returns 404 on that
host. Production also declares a Workers custom-domain
route for canonical `x402.rynocrypto.com` (apply gated — see
[`docs/runbooks/x402-public-hostname.md`](./runbooks/x402-public-hostname.md)).

## Local commands

```sh
npm ci
npm run test -w @terrahash/x402-gateway
npm run build -w @terrahash/x402-gateway
npm run deploy -w @terrahash/x402-gateway -- --env production
```
