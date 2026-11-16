# Edge gateway foundation specification

## Current behavior

Applications:

| App                 | Role                                                                            |
| ------------------- | ------------------------------------------------------------------------------- |
| `apps/edge-gateway` | Autopilot edge gateway — Wrangler + Worker-first asset routing                  |
| `apps/x402-gateway` | MG Path A x402 health stub — replaces legacy `terrahash-x402-worker-production` |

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

| Request                                                 | Behavior                                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /healthz`                                          | `200` with `status`, `service: x402-gateway`, and `monetization_gateway_mode` (stub until MG enabled). |
| Other methods on `/healthz`                             | `405`, `Allow: GET`.                                                                                   |
| Every other path (incl. `/payments`, `/v1/invocations`) | Consistent `404`.                                                                                      |

No static assets, no origin proxy, no facilitator calls, no CORS. MG settle
remains founder-gated (`docs/x402-gateway.md`, `docs/runbooks/x402-cutover.md`).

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

**Payment planning (docs only):** founder Phase B admission remains Cloudflare
x402 / **Monetization Gateway** (Path A). Cloudflare Agents also document Worker
`x402-hono`/x402-proxy (Path B: Worker as resource server that gates payment and
calls an existing facilitator) and Agents SDK `paidTool` (Path C); this
repository must **not** adopt Path B as Autopilot’s primary seller path (it
does not produce MG-issued `PAYMENT-CONTEXT` for Autopilot origin) or implement
a homemade facilitator. **Payment channels inventory:** Path A x402/MG
(primary), **MPP** (named peer channel — cards via Stripe + stablecoins +
custom; one-way **MPP clients → existing x402**; payment-method-specific settle
such as `tempo.charge`, not Path B’s facilitator model; live `mppx` /
mpp-proxy accept **founder-gated**), plus Autopilot-side Stripe and Google
**AP2** client rails into the same entitlement model. Channel listing ≠ live
enablement. **ANP** is not an edge MVP requirement (optional post-MVP research
only; see Autopilot protocol-lock notes and Project Autopilot
`docs/research/anp-implementation-review.md`). See
`docs/monetization-gateway.md`.

## Acceptance criteria

- Local commands work without an account or credentials.
- Health, method handling, correlation, demo asset isolation, 404s, CORS
  defaults, and no outbound functionality are covered by Workers runtime tests.
- Unknown configuration and missing remote environment setup fail closed.
- CI validates code/config/workflows/skills without deployment credentials.
- CD is manual-only, disabled by default, checks GitHub protection state, and
  deploys only a configured Worker after environment approval.
- No claim is made that cloud-side protections or deployments have been tested.
