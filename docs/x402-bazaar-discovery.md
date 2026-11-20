# CDP Bazaar discovery (Path B)

See Project store companion for the full Milestone A/B/C matrix. This repo note
tracks Worker-local behavior.

## Local behavior

- `apps/x402-gateway/src/discovery.ts` declares `extensions.bazaar` for
  `GET /v1/paid/ping` via `@x402/extensions/bazaar`.
- `@x402/hono` auto-registers the Bazaar resource-server extension when routes
  declare bazaar metadata.
- Proposed product `GET /v1/paid/insights/network-overview` stays fail-closed
  (no settle registration) until sibling delivery/entitlement demonstration
  gates pass. Public product example metadata is Option B (rights-cleared
  public-chain fields only; no Hashrate Index–derived metrics). Stale or
  unavailable delivery stubs return ≥400 so settle would cancel (D2 harness);
  the live Worker still does not register the product route for payment.

## Indexing is external

Declaring metadata does **not** index the resource. CDP indexes after a
successful facilitator **settle** against a public HTTPS URL. Do not run live
settle or `/validate` without separate authorization.

Official: https://docs.cdp.coinbase.com/x402/seller/get-discovered
