# CONTENT_GAPS — x402 discovery site

Unknown or deliberately omitted values. Do not invent replacements.

## Omitted OAuth well-known routes

- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-authorization-server`

**Why:** Production paid MCP on `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights` authenticates paid `tools/call` with **x402** (HTTP 402 + `PAYMENT-REQUIRED`), not client OAuth. Keycloak on the gateway is Worker→registry Layer A only. Verified unpaid probes 2026-12-14.

## Spec format pins / mismatches

- **MCP server-card:** No single official registry schema was pinned in-repo. Card shape follows public x402 discovery IA (e.g. clashofcoins server-card fields) plus verified endpoint/transport. Flagged in card `specPins`.
- **A2A agent-card:** Uses `protocolVersion: "0.2.6"` aligned with public discovery examples. Not a claim that Autopilot A2A wire is implemented (it is not).

## Pricing / per-call packaging

- Per-call Exact terms (`5000` atomic USDC / `$0.005`, `eip155:8453`, payTo ending `CaC4`) are verified from gateway code + 402 accepts.
- Each `tools/call` requires its own payment; no session token or call bundle — do not invent new SKUs.

## Content TODOs

| Item                                                            | Status                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formal privacy policy URL                                       | TODO — `/privacy` is a short local notice only                                                                                                    |
| Contact channels beyond `contact@rynocrypto.com`                | TODO if operator publishes more                                                                                                                   |
| Autopilot Agents endpoint / tools / pricing / agent-card skills | Intentionally absent while `status: planned`                                                                                                      |
| Sibling repo checkouts under `/agent/repos/`                    | Not present this run; tools compared via GitHub `btc-insights-mcp-server` `schemas/generated/tools-list.json` + vendored gateway artifact (match) |
| Live Cloudflare write verification                              | N/A — nothing deployed; DevOps GET inventory used in CONFLICT_REPORT.md                                                                           |

## External links (allowed exceptions)

- Paid MCP endpoint: `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`
- Cloudflare x402 docs: `https://developers.cloudflare.com/agents/tools/payments/x402/`
- x402 foundation: `https://github.com/x402-foundation/x402`
- Operator site: `https://rynocrypto.com/` / `https://www.rynocrypto.com/`
- X feed: `https://x.com/TerraHashIntel`
- Moltbook: `https://www.moltbook.com/u/ryno_cryptoclaw`
- Bug reports: `https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/issues`
- Discussions: `https://github.com/Ryno-Crypto-Mining-Services/terrahash-autopilot-plugin/discussions`
- Mailto: `contact@rynocrypto.com`

## Live offer SoT

- Shared registry: `scripts/lib/x402-live-offer.mjs`
- Drift test: `scripts/x402-live-offer-drift.test.mjs`
- Facts: `$0.005` / `5000` atomic, payTo ending `CaC4`, `eip155:8453`, exactly 8 Decision 6 tools, no session
