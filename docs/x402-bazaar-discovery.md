# CDP Bazaar discovery (Path B)

See Project store companion for the full Milestone A/B/C matrix. This repo note
tracks Worker-local behavior.

## Local behavior

- `apps/x402-gateway/src/discovery.ts` declares `extensions.bazaar` for
  `GET /v1/paid/ping` via `@x402/extensions/bazaar`.
- Paid MCP session `POST /v1/paid/mcp/btc-insights` unpaid 402 challenges
  include HTTP POST JSON Bazaar discovery on the `PAYMENT-REQUIRED` payload
  via `createPaymentRequiredResponse(..., paidMcpBtcInsightsBazaarExtensions())`
  in `cdp-session-gate.ts`. The session CDP server registers
  `bazaarResourceServerExtension` (same as `@x402/hono` auto-register).
- Shape (official [Bazaar spec](https://github.com/x402-foundation/x402/blob/main/specs/extensions/bazaar.md)
  - `@x402/extensions/bazaar` — **not** Agentic Market wizard samples that
    swap request/response):
  * `info.input`: `type: "http"`, `method: "POST"`, `bodyType: "json"`,
    `body` = JSON-RPC `tools/call` for `get_network_hashrate` (`sma`/`span`)
  * `info.output.example`: illustrative JSON-RPC **result** (not live data)
  * `schema`: validates `info` (request body schema + output example schema)
- `@x402/hono` auto-registers the Bazaar resource-server extension when routes
  declare bazaar metadata.
- Proposed product `GET /v1/paid/insights/network-overview` stays fail-closed
  (no settle registration) until sibling delivery/entitlement demonstration
  gates pass. Public product example metadata is Option B (rights-cleared
  public-chain fields only; no Hashrate Index–derived metrics). Stale or
  unavailable delivery stubs return ≥400 so settle would cancel (D2 harness);
  the live Worker still does not register the product route for payment.

## Listing Exact (paid MCP)

`POST /v1/paid/mcp/btc-insights` unpaid 402 `accepts[0]`: scheme `exact`,
network `eip155:8453` (mainnet overlay), amount **`10000`** (`$0.01` USDC,
6 decimals), asset Base USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`,
existing payTo, `maxTimeoutSeconds` 300. Diagnostic ping stays `$0.001` so Exact
SKUs do not collide when Path B is armed.

## Facilitator URL (CDP, not x402.org)

Configured Worker / `@coinbase/x402` client base:

`https://api.cdp.coinbase.com/platform/v2/x402`

Official `CDP_FACILITATOR_URL` / `createFacilitatorConfig` use that root;
`HTTPFacilitatorClient` appends `/verify`, `/settle`, `/supported`. Agentic
Market Express wizard scaffolds sometimes pass
`.../platform/v2/x402/facilitator` (mirroring `https://x402.org/facilitator`).
**Do not switch the Worker client to the `/facilitator` suffix** — JWT path
binding and verify/settle would miss the CDP API. `x402.org` remains rejected
by `isAllowedFacilitatorEndpoint`.

## GET / HEAD vs POST 402

`POST /v1/paid/mcp/btc-insights` is the paid resource (`info.input.method`
is `POST`). Unpaid **POST** (empty or tools/call) returns **402** with
`PAYMENT-REQUIRED` + Bazaar. Unpaid **GET/HEAD** stay **405**
(`Allow: POST`) — CDP validate takes an explicit `method` (use `POST`); a
wizard GET probe that sees 405 is not a paid-path failure. Spec does not
require 402 on every HTTP method for a POST-declared resource.

## Indexing is external

Declaring metadata does **not** index the resource. CDP indexes after a
successful facilitator **settle** against a public HTTPS URL. Do not run live
settle or `/validate` without separate authorization.

Official: https://docs.cdp.coinbase.com/x402/seller/get-discovered
