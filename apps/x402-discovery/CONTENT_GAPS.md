# CONTENT_GAPS — x402 discovery site

Unknown or deliberately omitted values. Do not invent replacements.

## Omitted OAuth well-known routes

- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-authorization-server`

**Why:** Production paid MCP on `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights` authenticates paid `tools/call` with **x402** (HTTP 402 + `PAYMENT-REQUIRED`), not client OAuth. Keycloak on the gateway is Worker→registry Layer A only. Verified unpaid probes 2026-12-14.

## Spec format pins / mismatches

- **MCP server-card:** No single official registry schema was pinned in-repo. Card shape follows public x402 discovery IA (e.g. clashofcoins server-card fields) plus verified endpoint/transport. Flagged in card `specPins`.
- **A2A agent-card:** Uses `protocolVersion: "0.2.6"` aligned with public discovery examples. Not a claim that Autopilot A2A wire is implemented (it is not).

## Pricing / session packaging

- Per-call Exact terms (`10000` atomic USDC / `$0.01`, `eip155:8453`, payTo ending `CaC4`) are verified from production 402 + gateway code.
- Session wording on the 402 description (“1-hour session of 10 tool calls”) is documented as current challenge text; broader session/bundle product packaging may still change — do not invent new SKUs.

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
- Mailto: `contact@rynocrypto.com`
