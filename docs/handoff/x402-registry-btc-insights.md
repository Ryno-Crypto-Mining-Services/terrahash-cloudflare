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
in `paid-routes.json` (`enabled=false`). Staging may open the session path via
Wrangler var `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true` **plus** the staging
Sepolia/CDP pin (runtime overlay; table stays fail-closed). Checked-in
production sets `X402_PAID_MCP_BTC_INSIGHTS_ENABLED=true`,
`X402_PAID_MCP_SESSION_SETTLE_ENABLED=true`, `X402_SETTLE_MODE=cdp`,
`X402_MAINNET_OPT_IN=true`, and `X402_ENTITLEMENT_REPORT_ENABLED=true` so a
deploy cannot disarm the live paid route. `$0.01` USDC buys a 1-hour session
of 10 tool calls (`$0.001` per call). The opening `tools/call` counts as
call 1. Session price stays `$0.01` (10000 atomic) so it does not collide
with ping at `$0.001`. Product stays disabled at `X402_PRODUCT_PRICE=$0.01`.
Unpaid session-opening returns **402**. Free MCP handshake methods are
answered locally and are not proxied with the shared Keycloak credential.
Live settle / registry forward still require armed CDP session settle +
Keycloak + session secrets. Deploy still needs separate owner approval.
