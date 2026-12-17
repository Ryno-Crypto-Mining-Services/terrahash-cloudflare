# Production endpoints (verified)

Verified public production facts for BTC Insights MCP and x402. Host config in
this repository still uses `${AUTOPILOT_MCP_URL}` / `${BTC_INSIGHTS_MCP_URL}`
placeholders — operators set values from this page. Do not invent additional
FQDNs. Do not paste secrets, unpaid origin bypasses, or stale session SKUs.

**Open for business** means BTC Insights MCP is public and consumable via
**x402 paid MCP** (flat Exact USDC per `tools/call`).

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
| Amount | `5000` atomic USDC (**$0.005**) per `tools/call` |
| Session token | Not used (ignored if sent) |
| Free methods | `initialize`, `tools/list`, `ping` (answered by the gateway) |
| Paid methods | `tools/call` only |
| Clients | Stock streamable-HTTP MCP (`Accept: application/json, text/event-stream`) |
| payTo | `0x52d046b281e630aA20f89E7e82d9B1F5cBc0CaC4` (ends `CaC4`) |

## Public paid tools (exactly 8)

Paid `tools/call` must send a real allowlisted MCP body with `params.name` set
to one of these catalog ids. Never send a bare `{"method":"tools/call"}` body.

- `get_braiins_spot_orderbook`
- `get_braiins_spot_trades`
- `get_braiins_spot_bars`
- `get_braiins_spot_stats`
- `get_braiins_spot_settings`
- `get_derivatives_orderbook`
- `get_pool_hashrate`
- `get_network_overview`

Do not advertise a larger public callable set. Additional capabilities are
planned through TerraHash Autopilot agents and are not publicly callable on
this paid MCP path. Upstream gateway catalog schemas win on conflict.

## This client and payment

`autopilot-plugin` remains **detect-and-stop** on HTTP 402 (`payment_required`).
It does not settle, sign, or auto-pay. Wallet guidance lives in
[`x402-wallet.md`](./x402-wallet.md).
