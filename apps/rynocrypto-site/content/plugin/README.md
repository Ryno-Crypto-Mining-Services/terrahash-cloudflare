<p align="center">
  <img src="assets/terrahash-autopilot-hero.jpg" alt="TerraHash Autopilot" />
</p>

# terrahash-autopilot-plugin

Host connector for TerraHash Autopilot and BTC Insights. It ships Cursor
skills, URL placeholders, and the `autopilot-plugin` client. The client
speaks MCP `2025-06-18` only and stops if a server answers with another
revision. It is read-only. HTTP 402 is detect-and-stop: the client does not
pay, move funds, or log keys or credential values.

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

Skill files live in `plugins/terrahash-autopilot/skills/<name>/SKILL.md`.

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

Copy this prompt into the host agent. It installs the skills and the client,
writes placeholder config, and checks that an x402-capable wallet is present.
It does not pay, move funds, or log keys or credential values.

```text
Install and set up TerraHash Autopilot from
https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin.
Speak MCP revision 2025-06-18 only. If a server answers with any other
revision, stop.

Do not write secret values into files, prompts, or logs. Do not print
environment variables. Do not pay. Do not move funds. Do not log tokens or
keys. If Autopilot or BTC Insights returns HTTP 402 or the code
payment_required, stop.

1. Install the client and the skills.

python3 -m pip install "git+https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin.git#subdirectory=plugins/terrahash-autopilot"

Clone the repository if this machine does not already have it, then copy
plugins/terrahash-autopilot to ~/.cursor/plugins/local/terrahash-autopilot
and reload Cursor so the skills load.

2. Write config with URL placeholders only.

autopilot-plugin init
autopilot-plugin init --mcp-json servers.json

Leave servers.json in this shape. Do not add headers.

{
  "mcpServers": {
    "autopilot": { "url": "${AUTOPILOT_MCP_URL}" },
    "btc-insights": { "url": "${BTC_INSIGHTS_MCP_URL}" }
  }
}

The operator environment must already contain AUTOPILOT_MCP_URL and
BTC_INSIGHTS_MCP_URL. If either name is unset, stop and ask the operator to
set it. Autopilot's URL must be loopback (127.0.0.1, ::1, or localhost).
Do not invent a public hostname. Then run:

autopilot-plugin doctor
autopilot-plugin list-services

3. Check for a valid x402-capable wallet. This check does not pay.

Add a separate host MCP entry named wallet-mcp whose only field is
"url": "https://wallet-mcp.coinbase.com". Put that entry in the operator's
Cursor MCP config, not in servers.json and not in autopilot-plugin.yaml.
Do not add headers or credential fields.

When Coinbase offers an agent wallet, decline it so the session stays in
approval mode. Do not create a local private key. Do not fund a wallet.

Call the Wallet MCP tool get_wallets. The check passes only when that call
returns at least one wallet the person controls. Report present or absent.
Do not print keys, seed phrases, or session material. If get_wallets is
missing or returns no wallet, say the wallet check failed and stop.

Do not call initiate_x402_request, complete_x402_request, send, swap, or
send_calls.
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
| Paid MCP `POST /v1/paid/mcp/btc-insights` (production) | Exact **1000** atomic USDC (**$0.001**) on `eip155:8453`, payTo ending `CaC4` |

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
