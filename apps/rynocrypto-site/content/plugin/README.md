<p align="center">
  <img src="assets/terrahash-autopilot-hero.jpg" alt="TerraHash Autopilot" />
</p>

# terrahash-autopilot-plugin

Host connector for TerraHash Autopilot and BTC Insights. It ships Cursor
skills, URL placeholders, and the `autopilot-plugin` client. The client
speaks MCP `2025-06-18` only and stops if a server answers with another
revision. It is read-only. HTTP 402 is detect-and-stop: the client does not
pay, move funds, or log keys or credential values.

Agent docs: <https://discovery.rynocrypto.com/>. The BTC Insights skill on
that site is `/skills/terrahash-btc-insights/SKILL.md`.

## Services and skills

| Service | What the skills call | Skill |
|---|---|---|
| Autopilot MCP | Connect the host | `connect-autopilot-mcp` |
| Autopilot MCP | `estimate_mining_profitability` | `estimate-mining-profitability` |
| Autopilot MCP | `network_market_brief` | No skill. The client allowlists this read-only tool. |
| BTC Insights MCP | Connect the host | `connect-btc-insights-mcp` |
| BTC Insights MCP | `get_current_hashprice`, `get_hashprice` | `btc-hashprice-read` |
| BTC Insights MCP | `get_network_overview` | `btc-network-overview` |
| Autopilot A2A 0.3.0 | `message/send`, `tasks/get` | `connect-autopilot-a2a` |
| Agentic Market listing | Find the listing, then use the skills above | `discover-terrahash-listing` |

Skill files live in `plugins/terrahash-autopilot/skills/<name>/SKILL.md`.

Listing: <https://agentic.market/services/x402-rynocrypto-com>

That page is the Agentic Market record for `x402.rynocrypto.com`. The listed
endpoint is the production paid MCP path
`POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`. The listing
publishes an average of **$0.01** per request. `discover-terrahash-listing`
sends an installing agent to that page and then to the skills in the table.

The client also allowlists these BTC Insights read-only tools. This
repository has no dedicated skill for them: `get_hashprice_volatility`,
`get_network_hashrate` (production paid-MCP / grant canary tool),
`get_network_difficulty`, `get_network_difficulty_adjustment`,
`get_asic_models`, `get_asic_energy_calc`, `calculate_mining_economics`,
`get_coingecko_btc_price`.

## Install

```sh
python3 -m pip install "git+https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin.git#subdirectory=plugins/terrahash-autopilot"
```

In Cursor, import
`https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin`
under **Dashboard → Plugins & MCPs → Team marketplaces → Import from a
repository**, then install **terrahash-autopilot**. Without a team
marketplace, copy `plugins/terrahash-autopilot` to
`~/.cursor/plugins/local/terrahash-autopilot` and reload Cursor.

Set `AUTOPILOT_MCP_URL` and `BTC_INSIGHTS_MCP_URL` in the operator
environment or under **Plugins → Configure**. Generated host config keeps
those names as `${AUTOPILOT_MCP_URL}` and `${BTC_INSIGHTS_MCP_URL}`.

## Agent prompt

Copy this prompt into the host agent. Full instructions are at
<https://discovery.rynocrypto.com/>. The agent skill on that site is
`/skills/terrahash-btc-insights/SKILL.md`.

```text
Read the full instructions at https://discovery.rynocrypto.com/ and the agent skill at https://discovery.rynocrypto.com/skills/terrahash-btc-insights/SKILL.md.

Connect to the TerraHash BTC Insights MCP endpoint at https://x402.rynocrypto.com/v1/paid/mcp/btc-insights. Call tools/list (free), then for a paid tools/call handle the HTTP 402 PAYMENT-REQUIRED challenge with Exact USDC on Base (eip155:8453). Do not control miners, pools, power, firmware, trading, or withdrawals.

tools/list returns real input schemas for all 38 tools. A tools/call with invalid arguments is rejected with HTTP 400 and JSON-RPC error -32602 before any payment.
```

## Production public paths

Production endpoints:

- Paid MCP via x402:
  `POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`

Open for business = that paid MCP path (not product HTTP settle). Details,
Exact challenge amount, and tool-call shape:
[`docs/production-endpoints.md`](docs/production-endpoints.md).

Host config in this repo still uses `${AUTOPILOT_MCP_URL}` and
`${BTC_INSIGHTS_MCP_URL}` placeholders. Operators set them to an approved URL
from that page (or loopback for local demos).

## Prices

| Service | Price |
|---|---|
| Autopilot MCP `estimate_mining_profitability` | Not published |
| Autopilot MCP `network_market_brief` | Not published |
| Autopilot A2A `message/send` and `tasks/get` | Not published |
| Free registry BTC Insights MCP | No x402 charge on the registry path |
| Paid MCP `POST /v1/paid/mcp/btc-insights` (production) | Exact **10000** atomic USDC (**$0.01**) on `eip155:8453` buys a 1-hour session of 10 `tools/call` (**$0.001** per call); payTo ending `CaC4` |
| Same path on the Agentic Market listing | Average **$0.01** per request, as published at <https://agentic.market/services/x402-rynocrypto-com> |

`initialize`, `tools/list`, and `ping` are free (gateway). Only `tools/call`
is paid. After payment, the Worker returns a signed session token in
`X-TerraHash-Session-Token`; send that header on later calls. Stock
streamable-HTTP MCP clients (`Accept: application/json, text/event-stream`)
are supported.

Product HTTP unpaid challenges use **10000** atomic (**$0.01**). That is a
separate path and is not the open-for-business definition for this plugin.

`autopilot-plugin` detects HTTP 402 and stops. It does not pay.

## Other hosts

Claude Desktop uses Custom Connectors for the public registry URL. A local
stdio bridge is pinned to `mcp-remote@0.17.4` in
`fixtures/claude-desktop.mcp-remote.example.json`. Host matrix:
[`docs/hosts.md`](docs/hosts.md). Hermes, ChatGPT, Grok, and OpenClaw notes
are docs-only: [`docs/hermes.md`](docs/hermes.md),
[`docs/chatgpt.md`](docs/chatgpt.md), [`docs/grok.md`](docs/grok.md),
[`docs/openclaw.md`](docs/openclaw.md).

## Validate locally

```bash
python3 --version   # >= 3.12
python3 scripts/validate_skills.py
python3 scripts/validate_mcp_json.py
python3 -m unittest discover -s tests -v
python3 scripts/validate_pins.py
python3 scripts/validate_store.py
```
