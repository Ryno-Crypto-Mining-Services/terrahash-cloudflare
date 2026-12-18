# CDP Bazaar discovery (Path B)

See Project store companion for the full Milestone A/B/C matrix. This repo note
tracks Worker-local behavior.

## Local behavior

- Diagnostic `GET /v1/paid/ping` does **not** declare `extensions.bazaar`.
  `@x402/extensions` v2 has no spec `discoverable: false` field (that key
  fails validation), so the route omits the extension. A settle of the ping
  therefore has no discovery metadata for CDP to catalog. Paid paths on a
  `*.workers.dev` host return **404** before any 402, so that host cannot
  be settled or indexed. `/healthz` on workers.dev stays **200**.
- Paid MCP session `POST /v1/paid/mcp/btc-insights` unpaid 402 challenges
  include Bazaar metadata on the `PAYMENT-REQUIRED` payload. The session
  CDP server registers `bazaarResourceServerExtension` (same as
  `@x402/hono` auto-register).
- A request with **no** `?tool=` (bare GET/HEAD/POST, including
  `?challenge=mcp` alone) declares the **HTTP POST JSON** extension
  (`paidMcpBtcInsightsBareHttpBazaarExtensions`) and sets `resource.url`
  to the bare session URL, for example
  `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`. `info.input` is
  `type: "http"`, `method: "POST"`, `bodyType: "json"`, and `body` is a
  JSON-RPC `tools/call`. `params.name` is an enum of every btc-insights
  `allowedTools` entry from `paid-routes.json` (the Decision 6 paid
  allowlist). `params.arguments` is described as tool-specific, and the
  example `params` object is one allowlisted call
  (`get_pool_hashrate` with `arguments.currency_type` `BTC`), not null
  and not `{ "currency_type": "BTC" }` by itself. `info.output.example`
  is a JSON-RPC success envelope whose `result.content` is an array of
  content blocks, with an illustrative pool snapshot inside that text.
  `resource.description` is the server summary
  (`paidMcpBareHttpServerDescription`): every allowlisted tool name plus
  that tool's catalog prose. `extensions.bazaar.schema` is the HTTP
  schema from `declareDiscoveryExtension`. Verify and settle of a
  payment whose `resource.url` is that bare URL pass the same HTTP
  block, so the facilitator catalogs the bare entry.
- A request **with** `?tool=<toolName>` declares the **per-tool MCP**
  extension (`paidMcpBtcInsightsBazaarExtensions(toolName)`). Catalog key
  is the tuple (`resource.url`, `toolName`). `resource.url` is the
  request-derived session URL plus `?tool=<toolName>`, for example
  `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights?tool=get_network_overview`
  when that host is the request origin. `resource.description` on that
  challenge is the same catalog prose as `info.input.description`
  (`paidMcpChallengeResourceDescription`) — not the session metering
  sentence — because buyers echo `resource` into `paymentPayload` and CDP
  screens it with bazaar metadata. The bare HTTP entry uses
  `paidMcpBareHttpServerDescription` (every allowlisted tool) for the
  same reason. Session metering remains in
  `paidMcpBtcInsightsDescription` for path-level session UX (for example
  non-CDP challenge bodies). The 402 JSON body copies the same `resource`
  object and the same `extensions.bazaar` block as the header.
  When CDP built the challenge, the JSON `accepts` field is the header's
  `accepts` array (scheme, network, atomic `amount`, `asset`, `payTo`), not
  a single object. Other paid routes keep the path-only `accepts` object.
  The query value is the tool name from the synced artifact. The CDP
  indexer can POST that URL; the Worker sees `tool` and the 402, verify,
  and settle resource all use the same `?tool=` URL. A payment whose
  resource is one tool cannot open a `tools/call` for another tool. The
  live transport for normal MCP clients stays
  `POST /v1/paid/mcp/btc-insights` (no query): `initialize` and `tools/list`
  stay free there, and a `tools/call` on that bare path is challenged with
  the HTTP entry above (the body tool does not rewrite `resource.url`).
  A `?tool=` value that does not match `params.name`
  is JSON-RPC `-32602` before any 402. `resource.iconUrl` is omitted: this
  repo has no public PNG or JPG icon. Payment binding accepts the
  `?tool=<toolName>` URL only for that tool, still accepts an in-flight
  `#<toolName>` URL and legacy `mcp://tool/<toolName>` on that same
  condition, and accepts the absolute HTTP session URL with no query and
  no fragment for any allowlisted tool on the path.
- Shape (`@x402/extensions@2.33.0` MCP `declareDiscoveryExtension`):
  - `info.input.type`: `"mcp"`
  - `info.input.toolName`: the called tool
  - `info.input.description`: CDP catalog prose from
    `paidMcpBazaarCatalogDescription` (non-imperative “returns …” copy;
    no `Use when…` openings or cross-tool routing). `tools/list` still
    publishes the synced instructional artifact description unchanged.
  - `info.input.transport`: `"streamable-http"`
  - `info.input.inputSchema` and `info.input.example`: the same artifact
    `tools/list` reads. Examples are valid for that schema and unpaid
    `tools/call` of the example returns 402.
  - Empty or unparseable bodies with no `?tool=` keep the 402 and use the
    bare HTTP entry (example body `get_pool_hashrate`; `params.name`
    enum is the full paid allowlist). An allowlisted `?tool=` still
    selects that tool's MCP entry.
- `tools/list` and Bazaar both read `config/btc-insights-tools.json`,
  regenerated by `scripts/sync-btc-insights-tools.mjs` from
  `vendor/btc-insights-mcp-server/tools-list.json`. `tools/list` omits the
  example. There is no second hand-written schema.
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
network `eip155:8453` (mainnet overlay), amount **`5000`** (`$0.005` USDC,
6 decimals), asset Base USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`,
existing payTo, `maxTimeoutSeconds` 300. Staging keeps diagnostic ping at
`$0.001` so Exact SKUs do not collide when Path B is armed; production wrangler
pins `X402_PRICE` to `$0.005` with product settle fail-closed.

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

`POST /v1/paid/mcp/btc-insights` is the paid transport. Unpaid **POST**
(empty, a valid tools/call, or a tools/call that omits `params.name`)
returns **402** with `PAYMENT-REQUIRED`. With no `?tool=`, that challenge
is the bare HTTP POST JSON entry and the bare session URL. With an
allowlisted `?tool=`, it is that tool's MCP entry. Absent or null `arguments` are validated as `{}`
before that challenge, so a tool with required fields (for example
`get_braiins_spot_bars` / `interval`) returns **400** JSON-RPC `-32602` for a
missing key, `arguments: null`, and `arguments: {}`. Non-object
`arguments` and an unknown tool name also return **400** / `-32602`
before any 402; the unknown-tool error echoes the request id and names
the tool. An unpaid tools/call JSON body that does challenge is only the
`@x402/mcp` tool result: `{ jsonrpc, id, result }` with `result.isError`
and `structuredContent` equal to the decoded `PAYMENT-REQUIRED` object.
It does not repeat `error`, `accepts`, `resource`, `extensions`, or
`session` beside `result`. The default status is HTTP **402**. A client
reads that same body on HTTP **200** by sending `X-X402-MCP-Result: 200`
or `?challenge=mcp`. `PAYMENT-REQUIRED` stays on the header either way.
A request that carries a payment header stays on **402**. See
[`docs/x402-gateway.md`](./x402-gateway.md) for the opt-in and the
default-off `X402_MCP_EVENT_STREAM_CHALLENGE_200` flag.
A presented payment signature still requires `params.name`. Session tokens
are not credentials on this path.

Unpaid **GET** and **HEAD** on that path return the same **402** challenge.
Other methods stay **405** (`Allow: POST`). `initialize`,
`notifications/initialized`, `tools/list`, and `server/discover` stay free
and local, with or without a client `Mcp-Session-Id` (that header is not
echoed). An Accept value that is not JSON still 402s an unpaid tools/call
while `X402_MCP_EVENT_STREAM_CHALLENGE_200` is false. With that flag
true, Accept that includes `text/event-stream` at q > 0 uses the HTTP
200 tool result. Free methods keep **406** when JSON is not acceptable.

`server/discover` is the MCP 2026-07-28 discovery RPC (servers must
implement it). On `btc-insights` the unpaid response is a JSON-RPC result
with `resultType: "complete"`, `supportedVersions` (`2026-07-28` and
`2025-06-18`), `capabilities.tools` set to `{}`, server identity under
`_meta["io.modelcontextprotocol/serverInfo"]`, Bitcoin mining instructions,
`ttlMs`, and `cacheScope: "public"`. That capability object is not the tool
catalog. `2026-07-28` is listed because the Bazaar indexer opens with that
version and this route answers the unpaid handshake locally. The registry
session pin stays `2025-06-18`. The local `tools/list` for this route also
includes `resultType`, `ttlMs`, and `cacheScope` beside `tools`.
`@x402/mcp` and the bazaar spec do not put payment or bazaar metadata on
`tools/list`; an unpaid `tools/call` is still the payment challenge.

Other MCP rows do not get that Bitcoin document. With free forward on,
`server/discover` is forwarded upstream. Under the btc-insights overlay,
another MCP row's local discover result lists only `2025-06-18` and does
not describe Bitcoin. An unknown RPC such as `prompts/list` stays **402**
and does not open a session. `server/discover` is free only on MCP rows.
An A2A route classifies it as session-continuing: unpaid requests stay
**402**, with no MCP discovery payload and no service-credential forward.

Unpaid requests on this path log
`event=unpaid_probe` with HTTP method, path, status, and a short reason
token. `server/discover` and any other non-opening RPC also include
`rpc=<json-rpc method>`.
No body, header, or payment material is logged. Each isolate writes at most
4 expected 402 lines and 8 other statuses per minute, then drops further
lines. A 402 flood does not consume the budget for a 400.

`info.output` is present for every tool as lean
`{ "type": "json", "example": ... }` (no full MCP `outputSchema` spread into
the bazaar declaration). `get_network_overview` uses the Option B
`PAID_PRODUCT_OUTPUT_EXAMPLE`. Other tools fill only the output schema's
required fields with minimal placeholders (`"example"`, `0`, `false`, `[]`).
`info.input` still has `additionalProperties: false`. The official output
schema does not.

The Worker does not bundle `@x402/mcp`. `createPaymentWrapper` returns an
in-process tool result (`isError` / `structuredContent`) and settles inside
the tool callback. This gateway verifies once, then serves a 1-hour session
of 10 calls, and answers unpaid tools/call with HTTP 402 by default.
Clients that need a 2xx transport opt into HTTP 200 as described above.
The JSON body is that tool result alone. The `PAYMENT-REQUIRED` object is
`x402ResourceServer.createPaymentRequiredResponse` with
`declareDiscoveryExtension`, which is the call the wrapper makes. With no
`?tool=`, the resource URL is the bare https session URL and the extension
is HTTP POST JSON. With `?tool=<toolName>`, the resource URL is that https
URL plus the query. The bazaar spec keys an MCP catalog row by
(`resource.url`, `toolName`) and an HTTP row by the resource URL. Official
x402 MCP examples use `mcp://tool/<name>` as `resource.url`; that string is
not the HTTP URL the indexer POSTs. A `#toolName` fragment is not sent to
the server and URL normalizers strip it, so fragment URLs collapse to the
bare path. This gateway advertises `?tool=<toolName>` only when the request
already has that query, so each tool stays distinct from the bare https URL
listed as type `http`. The same string is on the 402 challenge, on payment
verify/settle resource matching, and on the bazaar extension. An in-flight
payment that still echoes `#toolName` is accepted only for that tool. A
bare-URL payment's verify and settle declarations are the HTTP block; a
`?tool=` or legacy tool URL keeps the MCP block. The facilitator HTTP body
stays `{ x402Version, paymentPayload, paymentRequirements }`. A client that
echoes `extensions` from the 402 puts that bazaar object on
`paymentPayload`.

## Checking the CDP catalog

After a deploy, the public discovery MCP is
`GET https://api.cdp.coinbase.com/platform/v2/x402/discovery/mcp`
(`search_resources`, `proxy_tool_call`). That read is not part of CI and
is not a paid call to this gateway. Do not run it from tests.

## Indexing is external

Declaring metadata does **not** index the resource. The CDP Bazaar indexer
keys entries by (`resource.url`, `toolName`), builds them from the 402
extension, and indexes only after a successful facilitator **settle**.
The diagnostic ping omits that extension, so settling it does not catalog
the ping URL. Paid MCP btc-insights metadata, price, and payTo are unchanged.
Do not run live settle or `/validate` without separate authorization.

After settle, the Worker logs `event=bazaar_extension` with the facilitator
outcome (`success` / `processing` → accepted, `rejected` plus a sanitized
reason). The value is read from `SettleResponse.extensionResponses` (the
decoded `EXTENSION-RESPONSES` header) and, only if that is absent, from
`extensions.bazaar.status`. x402 spec §7.2.1 says that header is a
resource-server sidechannel and is not forwarded to the buyer.
`PAYMENT-RESPONSE` stays the tx-hash settle proof and does not carry
`extensionResponses`.

Official: https://docs.cdp.coinbase.com/x402/seller/get-discovered
