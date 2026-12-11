# ChatGPT packaging research (docs-only)

**Status:** research notes only. This repository does **not** ship a ChatGPT
plugin package, GPT Actions OpenAPI schema, or OpenAI marketplace submission
asset. Cursor’s `.cursor-plugin/` shape is **not** the ChatGPT package format.

**Evidence date (America/Denver):** 2026-12-05  
**Primary sources (fetched):**

- [Add custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Build an MCP server](https://developers.openai.com/plugins/build/mcp-server)

## What OpenAI supports today (verified)

| Path | What it is | TerraHash fit |
|---|---|---|
| **Custom MCP server → plugin** | ChatGPT Plugins UI: plus → “Add custom MCP server”; enter public HTTPS Server URL; SSE or streaming HTTP; auth = OAuth / none / mixed | **Customer path candidate** — paste BTC Insights registry URL (same as Claude Custom Connector) |
| **Portable Agent Plugins package** | Root `plugin.json` (Agent Plugins schema) + optional `skills/` + `mcp.json`; OpenAI extras under `extensions.com.openai` | **Different product shape** from Cursor `.cursor-plugin/plugin.json`. Dual-manifest deferred (Cursor-first D4) |
| **Codex compatibility layout** | `.codex-plugin/plugin.json`, optional `.mcp.json` / `.app.json` via `@plugin-creator` | Optional later; not authored in this PR |
| **Secure MCP Tunnel** | Dev/private tunnel for ChatGPT; **not** enough for public plugin submission | Operator testing only; customers use public registry HTTPS |
| **Legacy GPT Actions / OpenAPI** | Older Actions-style surface | **Do not invent** an Actions wrapper here; MCP remote is the current packaging path |

## Customer URL (if connecting manually)

Use the Project-approved registry OBO path from [`endpoints.md`](./endpoints.md):

`https://mcp-gateway.rynocrypto.com/registry/btc-insights/`

Requirements that match OpenAI’s public endpoint guidance:

- Public HTTPS on 443 (registry already is)
- Streamable HTTP MCP transport
- Auth against Keycloak-in-registry as Claude/Hermes would
- Customers never Tailscale; no Worker URL as primary discovery

Read-only TerraHash tools should advertise MCP `readOnlyHint` where upstream
supports it so ChatGPT treats them as read actions (write actions default to
confirmation).

## What this repo will not add in this workstream

- Root Agent Plugins `plugin.json` or `.codex-plugin/` tree
- An OpenAI `extensions.com.openai` marketplace listing package
- GPT Actions OpenAPI stubs
- Privacy-policy / directory submission assets (need Elvis OK)
- Paid x402 settle scripts (ChatGPT does not pay; see `docs/production-endpoints.md`)

## When a real ChatGPT package would start

Only after explicit Elvis go, and only as a **separate** decision from Cursor
marketplace submit:

1. Confirm free OBO works via ChatGPT “Add custom MCP server” against the
   registry URL (manual operator proof).
2. Decide Agent Plugins dual-manifest vs ChatGPT-only overlay (D4 was
   Cursor-first).
3. Privacy policy / developer listing fields for public directory.
4. Keep Autopilot MCP out until a public registry listing exists.

Until then: operators may document the manual Custom MCP URL; this plugin stays
Cursor-primary + portable skills.
