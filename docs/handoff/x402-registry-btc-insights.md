# Handoff: BTC Insights (x402 registry MVP)

**From:** terrahash-cloudflare ADR-x402-registry-gateway-mvp  
No cross-repo edits in this PR.

## Double-charge risk (conflict b)

`security/x402_seller.py` can wrap FastMCP tools with CDP verify/settle
in-origin. If `apps/x402-gateway` also sells per-session access to the
`btc-insights` slug, buyers can be charged twice.

## Required when Worker sells the slug

1. Keep in-origin seller **disabled** (`x402_enabled=false`) for deployments
   that route customers through the Worker session path.
2. Prefer registry + Worker Layer A Keycloak credential for gateway→backend
   auth; do not rely on a second origin paywall for the same product.
3. Confirm demo vs paid data modes remain labeled; no treasury/trading actions.

## Fixture row

Cloudflare ships a disabled `btc-insights` price row + registry mirror entry
in `paid-routes.json` (`enabled=false`). Runtime overlay
`X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true` plus CDP + (Sepolia **or** mainnet
with `X402_MAINNET_OPT_IN`) opens the session path without baking
`enabled=true` into the table.

**Production wrangler** pins the live arm (`X402_SETTLE_MODE=cdp`,
`X402_NETWORK=eip155:8453`, `X402_MAINNET_OPT_IN=true`, both paid-MCP flags
true, `X402_ENTITLEMENT_REPORT_ENABLED=true`, ping `X402_PRICE=$0.005`,
product `$0.005` but product flags false) so a deploy cannot reset those
config-keyed vars to stub. **Staging** stays Sepolia mint-smoke (session
settle flag false; ping `$0.001`, product `$0.01`). Secrets stay Worker
secrets, never wrangler vars.

**Pricing:** `$0.005` USDC (5_000 atomic) per `tools/call`. Each call
requires its own Exact payment (no session token or call bundle). Staging
keeps ping Exact-distinct at `$0.001` and product at `$0.01`.

**Handshake:** unpaid `initialize` / `tools/list` / `ping` /
`notifications/initialized` are answered locally (no Keycloak, no registry
proxy — TA-303). Stock MCP `Accept: application/json, text/event-stream`
is accepted; the Worker always replies JSON. Only `tools/call` is
payment-gated.

**Per-call settle:** after pay, the Worker returns `PAYMENT-RESPONSE` for
that call only. Do not send `X-TerraHash-Session-Token` (ignored if
present). Production still declares the durable `SESSION_LEDGER` binding
and `session-ledger-v1` migration for deploy safety; the request path does
not debit the ledger. Live settle / registry forward still require CDP
secrets + Keycloak + session signing keys — wrangler flags alone are not a
sale authorization. Deploy remains Elvis-yes.
