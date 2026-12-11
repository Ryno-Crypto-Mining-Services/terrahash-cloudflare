# Host support matrix

Honest host-connector support for Autopilot / BTC Insights. Verified public
URLs live in [`production-endpoints.md`](./production-endpoints.md). Customer
versus operator split: [`endpoints.md`](./endpoints.md). Packaging beyond
Cursor is documented here; proprietary ChatGPT/Grok store packages are **not**
shipped in this repository.

| Host | Support level | Mechanism |
|---|---|---|
| **Cursor** | Primary | Store index `.cursor-plugin/marketplace.json` → `plugins/terrahash-autopilot/` (manifest, `skills/`, `rules/`, `mcp.json`, `autopilot-plugin`) |
| **Claude Desktop / claude.ai** | First-class docs | Remote **Custom Connector** (HTTPS Streamable HTTP); local stdio via pinned `mcp-remote@0.17.4` |
| **Claude Code** | Secondary | Clone or copy `plugins/terrahash-autopilot/skills/`; follow `AGENTS.md` / `CLAUDE.md`. No root Agent Plugins `plugin.json` |
| **ChatGPT** | Docs-only research | Manual Custom MCP URL possible; no Agent Plugins / Actions package shipped — [`chatgpt.md`](./chatgpt.md) |
| **Hermes** | Docs + example config | MCP client against the registry URL; this plugin does not pay — [`hermes.md`](./hermes.md) |
| **OpenClaw** | Docs-only stub | `mcp.servers` Streamable HTTP to the registry — [`openclaw.md`](./openclaw.md) |
| **Grok / xAI** | Docs-only stub | Custom MCP connector URL — [`grok.md`](./grok.md) |

Autopilot Nexus (LibreChat) web UI is **out of MVP** (founder Phase D deferred).

---

## Cursor

1. Import this repository as a team marketplace (index
   `.cursor-plugin/marketplace.json`) and install `terrahash-autopilot`, or copy
   `plugins/terrahash-autopilot` to `~/.cursor/plugins/local/terrahash-autopilot`.
2. Install the direct client when you want the pinned negotiator:
   `python3 -m pip install "./plugins/terrahash-autopilot"`, then `autopilot-plugin`.
3. Set `AUTOPILOT_MCP_URL` and `BTC_INSIGHTS_MCP_URL` under Plugins → Configure.
4. Prefer loopback during local development:
   - Autopilot MCP: `http://127.0.0.1:18100/mcp`
   - Autopilot A2A (not via mcp.json): `http://127.0.0.1:18101/`
5. Production customer paths (verified; see
   [`production-endpoints.md`](./production-endpoints.md)):
   - Free / OBO BTC Insights:
     `https://mcp-gateway.rynocrypto.com/registry/btc-insights/`
   - Paid MCP via x402:
     `POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`
   - Customers never Tailscale.
6. Tailscale MagicDNS pattern (operator-private / diagnostics only):
   `http://terrahash-autopilot-mcp.<tailnet>:18100/mcp`

Shipped `plugins/terrahash-autopilot/mcp.json` keeps `${…}` placeholders.
Loopback example values:
`plugins/terrahash-autopilot/fixtures/mcp.example.json`.

cursor.com/marketplace submit remains deferred until Elvis OK. The repo-local
store index is not that submission.

---

## Claude Desktop / claude.ai (Custom Connectors)

Claude connects to **remote** MCP servers from Anthropic cloud infrastructure
over public HTTPS on port **443**. Private Tailscale / loopback URLs will not
work as Custom Connectors.

### Customer path — BTC Insights via registry

1. Open **Customize → Connectors** (Pro/Max) or org **Connectors** (Team/Enterprise).
2. **Add custom connector** → paste:  
   `https://mcp-gateway.rynocrypto.com/registry/btc-insights/`
3. Confirm the sign-in method Claude detects (OAuth / API key / none) against
   Keycloak-in-registry expectations. Do not paste secrets into this repo.
4. Enable the connector per conversation via **+ → Connectors**.

Official Anthropic guidance:
[Custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

Paid MCP uses the x402 host in
[`production-endpoints.md`](./production-endpoints.md). This plugin does not
pay.

### Do not put Streamable HTTP `url` in `claude_desktop_config.json`

`claude_desktop_config.json` is **stdio-only** (`command` required). A `"url"`
field is not a supported remote MCP entry and can cause the desktop app to
strip `mcpServers` on load. For remote HTTPS, use **Custom Connectors**, not
the local JSON file.

### Local loopback (developer) — stdio bridge

For a **local** HTTP MCP on the machine, bridge with `mcp-remote` as a stdio
command. Example fixture: `fixtures/claude-desktop.mcp-remote.example.json`.

```json
{
  "mcpServers": {
    "btc-insights-local": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote@0.17.4",
        "http://127.0.0.1:18000/mcp",
        "--transport",
        "http-only"
      ]
    }
  }
}
```

Pin `mcp-remote` to the reviewed version in that fixture (`0.17.4`). Do not
copy an unpinned `mcp-remote` or `@latest`.

That path is for operators developing against loopback. Customers use the
registry Custom Connector URL above.

### Autopilot MCP on Claude

Do **not** publish an Autopilot Custom Connector URL until a public registry
listing is approved. Registration artifacts remain `publishable: false`.

---

## Claude Code

Copy or submodule `plugins/terrahash-autopilot/skills/` into a project that Claude Code can load.
Keep `AGENTS.md` as the policy pointer. Dual Agent Plugins root manifest is
deferred (Cursor-first). Point any MCP config at the same registry URL for
BTC Insights, or at the paid x402 MCP path in
[`production-endpoints.md`](./production-endpoints.md).

---

## ChatGPT

Docs-only packaging research: OpenAI supports **Add custom MCP server** (public
HTTPS Streamable HTTP/SSE) and a separate **Agent Plugins** package shape that
is not Cursor’s `.cursor-plugin/`. This repo does **not** invent or submit a
ChatGPT/Codex plugin package (dual Agent Plugins manifest remains deferred).

Operators may manually point ChatGPT at the BTC Insights registry URL. Full
notes and non-goals: [`chatgpt.md`](./chatgpt.md).

---

## Hermes

Hermes is an MCP-capable operator/agent host. Configure `mcp_servers` in the
Hermes profile `config.yaml` with the BTC Insights registry URL (customer) or
Autopilot loopback (operator). Native Hermes MCP does not pay an HTTP 402.
Full notes and YAML example: [`hermes.md`](./hermes.md).

Fixture: `fixtures/hermes-mcp.example.yaml`. Do not use Tailscale as the
customer path.

---

## OpenClaw

Docs-only stub: configure `mcp.servers` with Streamable HTTP to the registry.
No OpenClaw package is maintained here. Details: [`openclaw.md`](./openclaw.md).

---

## Grok / xAI

Docs-only stub: Grok Custom MCP / Bring Your Own MCP accepts a public HTTPS
URL — use the BTC Insights registry path. No Grok store package here. Details:
[`grok.md`](./grok.md).

---

## A2A clients

Autopilot A2A listens separately (local default `:18101`). Use the
`connect-autopilot-a2a` skill. Do **not** treat BTC Insights as an A2A agent —
upstream documents design cards only; runtime is not implemented. Public A2A
cards remain gated (`publishable: false`).

---

## Marketplace directories (not host plugins)

Listing on Official MCP Registry, Glama, Docker MCP Catalog, or CDP x402 Bazaar
is **operator work** covered by Project `docs/marketplaces/` runbooks — not
performed by installing this plugin. This plugin does not settle payments.
