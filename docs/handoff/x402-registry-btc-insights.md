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
Sepolia/CDP pin (runtime overlay; table stays fail-closed). Production keeps
that var `false` and is stub+mainnet, so a stray flag still fails closed.
While the overlay is on, unpaid session-opening returns **402** via a
challenge-only gate (no settle). Live settle / registry forward still require
armed CDP session settle + Keycloak + session secrets — the flag alone is not
a sale authorization.
