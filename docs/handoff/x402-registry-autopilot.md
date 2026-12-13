# Handoff: Autopilot (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
No cross-repo edits in this PR.

## Price metadata (proposed)

Registry artifacts today lack USD price / session window / call cap / rate.
MVP price SSOT is `apps/x402-gateway/config/paid-routes.json` with a local
mirror fixture. Proposed Autopilot follow-up: optional
`metadata.x402_price` + session fields on registration JSON so CI can
cross-check without a Cloudflare-only table.

## Durable entitlement ledger (cross-repo contract)

| Layer                                | Owner                                 | Role                                                                                               |
| ------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Autopilot `packages/entitlement`     | `terrahash-autopilot`                 | **Source of truth** for sealed grants / settle evidence                                            |
| Worker `SessionStore` (memory or DO) | `terrahash-cloudflare` / x402-gateway | Edge **enforcement cache** for Layer B (`jti` counters, idempotency, revoke)                       |
| Worker entitlement-report client     | x402-gateway → Autopilot intake       | **Advisory sync** after product settle / session grant when `X402_ENTITLEMENT_REPORT_ENABLED=true` |

### Worker durable path (implemented, wrangler default-off)

- Interface: existing `SessionStore` (`getByJti` / `getByIdempotency` /
  `put` / `increment` / `revoke`).
- Idempotency key: `payer|idem|kind|slug|price`.
- Counters: by Layer B `jti`.
- Backend flag: `X402_SESSION_STORE_BACKEND=memory|durable` (local/staging
  default memory; production wrangler pins `durable`).
- Binding: `SESSION_LEDGER` → class `SessionLedgerDO` — declared on the
  production wrangler env; enable/deploy steps in `docs/x402-gateway.md`.
- Fail closed when durable configured but binding missing / RPC unreachable.
- Free MCP methods do not call the store (unaffected).

### Autopilot intake (read-only expectation)

- Prefer Autopilot sqlite (or stronger) multi-worker ledger as SSOT before
  treating live session sale as fully reconciled.
- Worker DO is **not** a second ledger; do not fork grant semantics in
  Autopilot based on Worker storage alone.
- When report flag is on, Worker fail-closes on intake failure at grant
  create (`onGrantCreated` / entitlement-report path).
- No Autopilot code changes required for this Cloudflare durable-store PR;
  optional follow-up: document intake acceptance of session-grant advisory
  payloads if distinct from product settle-evidence.

## Policy (unchanged)

Keep `execute_payment` and `publish_agent_card` denied regardless of registry
or Keycloak scopes.
