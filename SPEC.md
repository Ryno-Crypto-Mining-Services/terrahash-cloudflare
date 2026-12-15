# Edge gateway foundation specification

## Current behavior

Applications:

| App                 | Role                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `apps/edge-gateway` | Autopilot edge gateway — Wrangler + Worker-first asset routing                                                   |
| `apps/x402-gateway` | CDP Path B resource server (default-off) / MG Path A future — replaces legacy `terrahash-x402-worker-production` |

### edge-gateway

| Request                       | Behavior                                                                |
| ----------------------------- | ----------------------------------------------------------------------- |
| `GET /healthz`                | `200` with `{"status":"ok"}`; reports only that the Worker can respond. |
| Other methods on `/healthz`   | `405`, `Allow: GET`.                                                    |
| `GET /demo.json`              | Serves the checked-in, explicitly labeled harmless demo JSON.           |
| Other methods on `/demo.json` | `405`, `Allow: GET`.                                                    |
| Every other path              | Consistent `404`, including discovery-like paths and `/`.               |

Every response has a server-generated `X-Request-ID` and
`X-Content-Type-Options: nosniff`. Caller-supplied correlation headers are not
used as identity or trusted state. The Worker emits no request logs and makes
no network calls. CORS is not enabled. Static assets do not bypass the Worker:
`run_worker_first` is on and the code exposes only the exact demo path.

### x402-gateway

| Request                                                 | Behavior                                                                                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /healthz`                                          | `200` with `status`, `service`, MG mode, settle mode (no credential/arming booleans).                                                                  |
| Other methods on `/healthz`                             | `405`, `Allow: GET`.                                                                                                                                   |
| `GET /v1/paid/ping`                                     | Stub or `*.workers.dev` host: `404`. CDP without secrets: `503`. CDP armed on another host: x402 exact paywall, no Bazaar extension.                   |
| `GET /v1/paid/insights/network-overview`                | Stub: `404`. CDP + flags off: `503` fail-closed. Dual product flags on: settle-registered Option B.                                                    |
| `POST /v1/paid/{mcp\|agent}/:slug`                      | `*.workers.dev` host: `404`. Stub/default: `404`. Enabled price-table rows + armed deps: per-session sale (ADR); unknown/disabled stay `404` (no 402). |
| Every other path (incl. `/payments`, `/v1/invocations`) | Consistent `404`.                                                                                                                                      |

No static assets, no open/caller-directed origin proxy (`ORIGIN_BASE_URL`
forbidden), no CORS, no homemade facilitator. Allowlisted registry forward for
paid sessions is documented in `docs/adr/ADR-x402-registry-gateway-mvp.md`.
CDP Path B settle is default-off; MG Path A remains founder-gated
(`docs/x402-gateway.md`, `docs/runbooks/x402-cutover.md`).

## Configuration and boundaries

Local development needs only Node.js/npm and uses Wrangler's local runtime. No
bindings other than the local static asset fetcher exist. Local secrets are
optional and ignored; there are no required credentials. Staging and production
are explicit Wrangler environments with unmistakable placeholder values,
`workers_dev: false`, and no routes. Deployment remains inert until GitHub
environments and protection rules are independently configured and the
repository activation variable is deliberately enabled.

No Agent Card, skill advertisement, A2A/MCP endpoint, catalog schema, or
well-known metadata is served. `docs/` and skill fixtures are not public assets.
Future discovery publication requires a pinned protocol revision, validated
schemas, accurate capabilities, an approved public-field review, and contract
tests against the canonical owner.

## Deferred capabilities

Backend proxying, identity, authorization, entitlement, model routing, MCP/SSE,
payments, persistent state, Cloudflare bindings, Access/Tunnel, DNS, WAF,
logging integrations, and provisioning are absent beyond the documented S4/S6/S7
allowlisted origin-proxy and Monetization Gateway modes. Worker health does not
indicate backend task-execution readiness.

**Payment planning:** While MG is closed beta, `apps/x402-gateway` may arm
**Coinbase CDP Path B** (resource server → CDP facilitator) on
`terrahash-x402.*` with `X402_SETTLE_MODE` default-off. Founder Phase B
**primary** settle design remains Cloudflare **Monetization Gateway** (Path A)
for Autopilot origin `PAYMENT-CONTEXT`. Path B does not mint MG JWTs and is not
a homemade facilitator. Agents SDK `paidTool` (Path C) stays deferred.
**Payment channels inventory:** Path A x402/MG (future primary), Path B CDP
(interim hostname), **MPP** (named peer channel — founder-gated), plus
Autopilot-side Stripe and Google **AP2**. Channel listing ≠ live enablement.
**ANP** is not an edge MVP requirement. See `docs/monetization-gateway.md`.

## Acceptance criteria

- Local commands work without an account or credentials.
- Health, method handling, correlation, demo asset isolation, 404s, CORS
  defaults, and no outbound functionality are covered by Workers runtime tests.
- Unknown configuration and missing remote environment setup fail closed.
- CI validates code/config/workflows/skills without deployment credentials.
- CD is manual-only, disabled by default, checks GitHub protection state, and
  deploys only a configured Worker after environment approval.
- No claim is made that cloud-side protections or deployments have been tested.
