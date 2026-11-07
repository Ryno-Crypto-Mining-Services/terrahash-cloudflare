# Architecture and ownership

## Boundary

The implemented service is a tiny Worker health/demo surface. It does not
orchestrate agents, execute MCP, authenticate tenants, call backend services,
publish protocol metadata, or mutate mining/financial state. Worker health is
not backend readiness. All cross-repository interfaces below remain proposed
because sibling specifications and repositories could not be inspected; see
`docs/discovery.md`.

## Proposed ownership/interface matrix

| Component                                                   | Owner                                | Caller → destination                 | Contract/schema                                | Identity and trust boundary                                                       | Timeout/retry/idempotency/streaming                                   | Deployment prerequisites                          | Status                              |
| ----------------------------------------------------------- | ------------------------------------ | ------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------- |
| Edge gateway and public static demo                         | `terrahash-cloudflare` (proposed)    | Public client → Worker               | Local routes in `SPEC.md`; no backend contract | Request ID generated at edge; caller headers are untrusted; no identity authority | No downstream calls; no retry or streaming                            | Local Wrangler only; remote setup is inert        | Implemented locally, runtime-tested |
| Autopilot orchestration and agents                          | `terrahash-autopilot` (proposed)     | Edge/backend caller → Autopilot      | Canonical contract/version unavailable         | Must be defined by canonical backend owner; edge must not mint identity           | Unknown; define deadlines, retry/idempotency and streaming with owner | Existing backend prerequisites unknown            | Proposed, unverified                |
| BTC Insights MCP execution                                  | `btc-insights-mcp-server` (proposed) | Agent/backend → MCP server           | MCP contract/version unavailable               | Backend identity and authorization remain authoritative                           | MCP/SSE, cancellation, retry and idempotency are unknown              | Existing service deployment is unknown            | Proposed, unverified                |
| Identity, authorization, entitlements, canonical schemas    | Existing backend owner (unverified)  | Trusted backend → service boundary   | Canonical contracts and versions unavailable   | Must define trust anchors, tenant binding, edge assertion validation              | Must define per-operation semantics                                   | No edge-owned identity system is introduced       | Proposed, unverified                |
| Durable application state, Redis coordination, quotas/locks | Existing backend owner (unverified)  | Backend services → existing state    | Existing schema/version unavailable            | Edge does not own or replace this state                                           | State consistency and retries remain backend-owned                    | No Worker state binding is configured             | Proposed, unverified                |
| Host/cluster infrastructure and connector installation      | `terrahash-ansible` (proposed)       | Operators/services → host or cluster | Manifests unavailable                          | Tailscale administration is separate from Cloudflare application connectivity     | Existing practices unknown                                            | Existing IaC/operations decisions unavailable     | Proposed, unverified                |
| DNS, routes, TLS, WAF, Tunnel, Access                       | To be decided by maintainers         | Client/operator → Cloudflare edge    | No IaC ownership verified                      | Access/service credentials and trust boundary undecided                           | Policy and failure behavior undecided                                 | Account/zone/plan approval and ownership required | Deferred; no resources configured   |

## Future proxy gate (not implemented)

Before any backend proxy exists, owners must approve explicit origin and route
allowlists; canonical identity/tenant propagation; removal of spoofable
identity headers; backend verification of edge assertions; selected
Access/service credentials; body/method limits; safe CORS; request deadlines;
structured errors; retry/idempotency; MCP/SSE streaming and cancellation if
required; and cache behavior. Authenticated or tenant-specific responses must
not be cached by default. No arbitrary URL proxy or outbound forwarding is
present.

## Discovery publication gate (not implemented)

Do not expose Agent Cards, A2A skills, catalogs, schemas, or `.well-known`
metadata until a pinned protocol revision, schema validation, accurate
capability description, approved public-field review, and contract tests with
the canonical owner exist. Discovery availability would not attest backend
execution health.
