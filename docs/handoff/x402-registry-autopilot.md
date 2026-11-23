# Handoff: Autopilot (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
No cross-repo edits in this PR.

## Price metadata (proposed)

Registry artifacts today lack USD price / session window / call cap / rate.
MVP price SSOT is `apps/x402-gateway/config/paid-routes.json` with a local
mirror fixture. Proposed Autopilot follow-up: optional
`metadata.x402_price` + session fields on registration JSON so CI can
cross-check without a Cloudflare-only table.

## Durable entitlement ledger (proposed / blocking live sale)

- `packages/entitlement` remains SSOT.
- Worker `InMemorySessionStore` is advisory / test-only (counters by Layer B
  `jti`).
- Prefer Autopilot sqlite (or stronger) multi-worker ledger before enabling
  live session sale; Worker DO/KV is an alternate durable cache, not a second
  ledger.
- When `X402_ENTITLEMENT_REPORT_ENABLED=true`, Worker fail-closes on intake
  failure at grant create.

## Policy (unchanged)

Keep `execute_payment` and `publish_agent_card` denied regardless of registry
or Keycloak scopes.
