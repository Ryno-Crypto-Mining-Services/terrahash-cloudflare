# Grok / xAI — docs-only stub

**Status:** docs-only. No TerraHash Grok store package or proprietary connector
bundle is maintained in this repository.

## Customer path (custom MCP connector)

xAI documents **Bring Your Own MCP** / custom connectors: add a public HTTPS
MCP server URL in Grok Connectors (web/iOS/Android). Grok reaches the server
from xAI infrastructure (loopback/Tailscale URLs will not work for customers).

Point Custom MCP at:

`https://mcp-gateway.rynocrypto.com/registry/btc-insights/`

See [`endpoints.md`](./endpoints.md). Complete whatever sign-in the registry
presents. Do not invent a Grok catalog listing from this plugin.

## API path (developers)

xAI remote MCP tools accept `server_url` + `server_label` (Streamable HTTP or
SSE) in API requests. That is an API integration, not a host-connector package
in this repo.

## Paid path

Paid MCP is the verified x402 host in `docs/production-endpoints.md`. Grok
Custom MCP does not pay. This plugin stops on HTTP 402.

## Explicit non-goals

- No Grok marketplace submission assets
- No Worker URL as primary discovery
- No Autopilot public connector claim while `publishable: false`
