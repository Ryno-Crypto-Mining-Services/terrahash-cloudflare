# Production endpoints (verified)

Verified public production facts for BTC Insights MCP and x402. Host config in
this repository still uses `${AUTOPILOT_MCP_URL}` / `${BTC_INSIGHTS_MCP_URL}`
placeholders — operators set values from this page. Do not invent additional
FQDNs. Do not paste secrets, full payTo addresses, or unpaid origin bypasses.

**Open for business** means BTC Insights MCP is public and consumable via
**x402 paid MCP** (not product HTTP settle, Coinbase intake, or Bazaar).

## Free / OBO registry (customers)

| Field | Value |
|---|---|
| Canonical public registry | `https://mcp-gateway.rynocrypto.com` |
| BTC Insights registry path | `https://mcp-gateway.rynocrypto.com/registry/btc-insights/` |
| Customers | **Never Tailscale** — public Cloudflare only |

Operator-private Tailscale MagicDNS and loopback remain valid for local or
admin diagnostics. They are not the customer front door.

## Paid MCP via x402

| Field | Value |
|---|---|
| Canonical public hostname | `https://x402.rynocrypto.com` |
| Production Worker | `terrahash-x402-gateway-production` |
| Operator URL | `*.workers.dev` for that Worker still works; prefer the brand host for customers |
| Paid MCP path | `POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights` |
| Unpaid challenge | HTTP **402** + Exact payment required |
| Network | `eip155:8453` (Base mainnet) |
| Amount | `10000` atomic USDC (**$0.01**) for a 1-hour session of 10 `tools/call` (**$0.001** per call) |
| Session token | Worker response header `X-TerraHash-Session-Token` (signed); send on later calls |
| Free methods | `initialize`, `tools/list`, `ping` (answered by the gateway) |
| Paid methods | `tools/call` only |
| Clients | Stock streamable-HTTP MCP (`Accept: application/json, text/event-stream`) |
| payTo | seller address ending in `CaC4` (last-4 only in docs) |

Product HTTP routes (for example `GET /v1/paid/insights/network-overview`) also
challenge Exact `10000` / **$0.01**. That is a **different path** (product HTTP
settle, not a paid MCP session) and is **not** the open-for-business definition
for this connector.

## Paid `tools/call` shape

Paid MCP verifies and canaries must send a real allowlisted MCP
`tools/call` with `params.name` set to a catalog tool id. Never send a bare
`{"method":"tools/call"}` body.

Verified canary / paid-verify tool:

- `get_network_hashrate` — grant canary and paid verify used this successfully

Other BTC Insights catalog ids the client allowlists (skills cover a subset):

- `get_current_hashprice`, `get_hashprice`, `get_hashprice_volatility`
- `get_network_overview`, `get_network_difficulty`, `get_network_difficulty_adjustment`
- `get_asic_models`, `get_asic_energy_calc`, `calculate_mining_economics`
- `get_coingecko_btc_price`

Upstream `catalog.yaml` wins on conflict.

## This client and payment

`autopilot-plugin` remains **detect-and-stop** on HTTP 402 (`payment_required`).
It does not settle, sign, or auto-pay. Wallet guidance lives in
[`x402-wallet.md`](./x402-wallet.md).
