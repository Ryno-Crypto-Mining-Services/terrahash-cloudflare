# Architecture and ownership

## Boundary

The implemented services are (1) a tiny Autopilot edge Worker health/demo
surface plus an **optional** allowlisted origin proxy (S4), and (2) an x402
MG Path A health stub (`apps/x402-gateway`) that replaces the legacy
dashboard Worker. Neither orchestrates agents, executes MCP, authenticates
end-user tenants via IdP, publishes protocol metadata, mints payment proofs,
or mutates mining/financial state. Worker health is not backend readiness.
Monetization Gateway owns 402; see `docs/origin-proxy.md` and
`docs/x402-gateway.md`.

## Proposed ownership/interface matrix

| Component                                                   | Owner                                                 | Caller → destination                                                            | Contract/schema                                | Identity and trust boundary                                                                                                             | Timeout/retry/idempotency/streaming                                   | Deployment prerequisites                          | Status                               |
| ----------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------ |
| Edge gateway and public static demo                         | `terrahash-cloudflare` (proposed)                     | Public client → Worker                                                          | Local routes in `SPEC.md`; no backend contract | Request ID generated at edge; caller headers are untrusted; no identity authority                                                       | No downstream calls; no retry or streaming                            | Local Wrangler only; remote setup is inert        | Implemented locally, runtime-tested  |
| Autopilot orchestration and agents                          | `terrahash-autopilot` (proposed)                      | Edge/backend caller → Autopilot                                                 | Canonical contract/version unavailable         | Must be defined by canonical backend owner; edge must not mint identity                                                                 | Unknown; define deadlines, retry/idempotency and streaming with owner | Existing backend prerequisites unknown            | Proposed, unverified                 |
| BTC Insights MCP execution                                  | `btc-insights-mcp-server` (proposed)                  | Agent/backend → MCP server                                                      | MCP contract/version unavailable               | Backend identity and authorization remain authoritative                                                                                 | MCP/SSE, cancellation, retry and idempotency are unknown              | Existing service deployment is unknown            | Proposed, unverified                 |
| Identity, authorization, entitlements, canonical schemas    | Existing backend owner (unverified)                   | Trusted backend → service boundary                                              | Canonical contracts and versions unavailable   | Must define trust anchors, tenant binding, edge assertion validation                                                                    | Must define per-operation semantics                                   | No edge-owned identity system is introduced       | Proposed, unverified                 |
| Durable application state, Redis coordination, quotas/locks | Existing backend owner (unverified)                   | Backend services → existing state                                               | Existing schema/version unavailable            | Edge does not own or replace this state                                                                                                 | State consistency and retries remain backend-owned                    | No Worker state binding is configured             | Proposed, unverified                 |
| Product object storage (generated artifacts)                | Cloudflare R2 (default); IaC in `terrahash-terraform` | Autopilot services / optional Worker binding → R2                               | Object-key + tenant prefix (proposed)          | Bucket-scoped R2 credentials; Amazon S3 opt-in only                                                                                     | Presigned URL / binding semantics TBD with backend owner              | Account, bucket, retention, restore plan          | Documented default; binding deferred |
| Host/cluster infrastructure and connector installation      | `terrahash-ansible` (proposed)                        | **Humans** → host/cluster via **Tailscale**                                     | Manifests unavailable                          | Tailscale is the human-operator plane (SSH/`kubectl`/admin UIs); not Workers↔origin                                                     | Existing practices unknown                                            | Existing IaC/operations decisions unavailable     | Proposed, unverified                 |
| DNS, routes, TLS, WAF, Tunnel, Access                       | To be decided by maintainers                          | **Services** → Cloudflare edge ↔ origin via **Tunnel**; apps via Workers/Access | No IaC ownership verified                      | Cloudflare Tunnel = infra/service connectivity (e.g. Worker → K3s); Access may gate app hostnames; not a substitute for Tailscale admin | Policy and failure behavior undecided                                 | Account/zone/plan approval and ownership required | Deferred; no resources configured    |

## Origin proxy gate (S4 partial)

Approved Autopilot contract: strip spoofable identity headers, attach
`X-Autopilot-Origin-Auth` shared secret, forward only `ORIGIN_PROXY_PATHS`
(default `/v1/invocations`) when `ORIGIN_BASE_URL` is configured. Default
config keeps `ORIGIN_BASE_URL` empty (proxy off). S7 adds a `public-staging`
Wrangler env sketch (`EDGE_PRINCIPAL_ID=public-edge`,
`MONETIZATION_GATEWAY_MODE=allowlisted`) still with empty origin and
`workers_dev=false` — see `docs/controlled-public-origin.md`. Remaining gates:
IdP JWT claims (WP-21), streaming/idempotency SLOs, and founder DNS/MG beta.
No arbitrary URL proxy.

## Discovery publication gate (not implemented)

Do not expose Agent Cards, A2A skills, catalogs, schemas, or `.well-known`
metadata until a pinned protocol revision, schema validation, accurate
capability description, approved public-field review, and contract tests with
the canonical owner exist. Discovery availability would not attest backend
execution health.

Labels: `[VERIFIED IMPLEMENTATION]`, `[DOCUMENTED, unverified]`, `[UNKNOWN]`. Deployment state of each Worker is [UNKNOWN] from code alone.

## Component overview

The primary architecture diagram is inline in the `## Architecture` section of [`README.md`](../README.md). The tables below describe the same components. Dashed edges are conditional on configuration flags. Hostnames are intentionally omitted.

## Components

| Worker                 | Evidence                                   | Verified behavior                                                                                                                                                                                                                                                                     | Label                                                                 |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| edge-gateway           | `apps/edge-gateway/src/index.ts`           | `GET /healthz`; `GET /demo.json` from ASSETS; `shouldProxyPath` routes to authenticated origin proxy; proxy returns 402 if PAYMENT-CONTEXT missing/invalid in allowlisted MG mode, 413 over 1 MiB, 503 if origin config incomplete, 502 if origin unreachable; else 404               | [VERIFIED IMPLEMENTATION]                                             |
| x402-gateway           | `apps/x402-gateway/src/index.ts`           | `GET /healthz`; paid paths 404 on workers.dev; CDP handler when `settleMode === "cdp"`; paid session paths 404 unless registry base URL, Keycloak token URL, session key and payment-context signing key are set and mode is not stub; 503 if session ledger unavailable; default 404 | [VERIFIED IMPLEMENTATION]                                             |
| x402-gateway storage   | `index.ts` exports `SessionLedgerDO`       | Durable Object for spent payment digests                                                                                                                                                                                                                                              | [VERIFIED IMPLEMENTATION] (export); binding per environment [UNKNOWN] |
| registry-gateway-proxy | `apps/registry-gateway-proxy/src/index.ts` | Service-binding target; path prefix `/registry/`; methods GET, HEAD, POST, DELETE; header allowlist; 403 otherwise, 405 on bad method                                                                                                                                                 | [VERIFIED IMPLEMENTATION]                                             |
| x402-discovery         | `apps/x402-discovery/src/worker.js`        | Static routes from generated table; GET/HEAD only (405 otherwise); 404 unknown; comment: "No bindings, no proxy, no payments, never HTTP 402."                                                                                                                                        | [VERIFIED IMPLEMENTATION]                                             |
| rynocrypto-site        | `apps/rynocrypto-site/worker.js`           | 301 from `www.` host to apex; POST `/beta` redirects 303 to `/beta`; beta handler; otherwise ASSETS; security headers                                                                                                                                                                 | [VERIFIED IMPLEMENTATION]                                             |

## Overlap with other repos

- `apps/x402-discovery` is authoritative over the separate repo `terrahash-x402-discovery`, per Elvis's decision on 2026-12-17 (10:22 PM MT). That decision also names it the live discovery Worker; the live-deploy status is Elvis's statement, not independently verified in code here.
