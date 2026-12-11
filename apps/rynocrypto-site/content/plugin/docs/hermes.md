# Hermes host connector notes

Hermes (`terrahash-operator` / hermes-agent) is an MCP-capable host. This plugin
does **not** vendor Hermes core or a payment plugin — it documents how to point
Hermes at TerraHash MCP surfaces safely.

Upstream Hermes MCP config lives in profile `config.yaml` under `mcp_servers`
([Hermes MCP guide](https://github.com/NousResearch/hermes-agent) tree:
`website/docs/user-guide/features/mcp.md`).

## Free / OBO path (customer)

Prefer mcp-gateway-registry HTTPS (customers never Tailscale):

```yaml
mcp_servers:
  btc-insights:
    url: "https://mcp-gateway.rynocrypto.com/registry/btc-insights/"
    # Auth: use Hermes remote MCP auth that matches Keycloak-in-registry
    # (typically auth: oauth). Do not paste live credentials into git.
```

Example fixture (placeholders only): `fixtures/hermes-mcp.example.yaml`.

After config:

1. Start a new Hermes session or `/reload-mcp` so tools register.
2. Call only catalog tool ids (`get_network_overview`, hashprice tools, …).
3. Preserve demo vs live provenance from tool results.

Skills in this repo (`connect-btc-insights-mcp`, `btc-network-overview`, …)
remain guidance for the agent; Hermes server-side policy still wins.

## Autopilot MCP / A2A

Autopilot registration artifacts remain `publishable: false`. Point Hermes at
loopback Autopilot MCP only for operator demos
(`http://127.0.0.1:18100/mcp`). Do not claim a public Autopilot registry listing
until Elvis approves one. A2A uses the separate Autopilot adapter and the
`connect-autopilot-a2a` skill — not BTC Insights.

## Paid path (x402) — this plugin does not pay

Hermes native MCP HTTP transport does **not** answer HTTP `402` /
`PAYMENT-SIGNATURE` by itself. The verified paid MCP URL is
`POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`
([`production-endpoints.md`](./production-endpoints.md)).

| Layer | Free OBO | Paid MCP |
|---|---|---|
| Hermes MCP `url` → registry | Documented here | Not sufficient alone |
| x402 paid MCP host | N/A | `x402.rynocrypto.com` (verified) |
| Payment helper (`@x402/fetch`, pay-cli, agent wallet) | N/A | Required — not this plugin |
| This client | N/A | Detect-and-stop on HTTP 402; no auto-pay |

Customer free/OBO discovery stays on `mcp-gateway.rynocrypto.com`. Paid MCP
uses the x402 host above. This plugin does not embed settle scripts, buyer
wallets, or credentials.

## What this repo will not ship for Hermes

- A Hermes core plugin or `pay` tool implementation
- Live BWS ids, buyer wallets, or Worker setting flips
- Production or staging deploys
- ChatGPT/Grok packaging (still docs-only elsewhere)
