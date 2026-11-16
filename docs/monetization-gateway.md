# Monetization Gateway allowlisted paid path (S6)

**Status:** Worker + config/docs ready. Live MG challenge/verify/settle is
**blocked** on Cloudflare closed-beta access, an eligible zone, and a US
receiving wallet. Do not treat offline Worker tests as live settle proof.

## Cloudflare Agentic Payments — path choice

Per Cloudflare [Agentic Payments](https://developers.cloudflare.com/agents/tools/payments/)
(x402 + MPP), sellers can charge via:

| Path                                                                                                                | Mechanism                                                                                                                                           | This repo                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A — Monetization Gateway**                                                                                        | Zone Dashboard/API rule; MG mints `PAYMENT-CONTEXT` for origin                                                                                      | **Phase B primary** — Worker only forwards + defense-in-depth                                                                                           |
| **B — `x402-hono` / CDP facilitator on `apps/x402-gateway`**                                                        | Worker is the **resource server**: gates 402 and calls **Coinbase CDP** hosted facilitator for verify/settle — Worker is not itself the facilitator | **Interim** on `terrahash-x402.*` while MG is closed beta (`X402_SETTLE_MODE`, default-off). Not a substitute for Autopilot origin MG `PAYMENT-CONTEXT` |
| **C — Agents SDK [`paidTool`](https://developers.cloudflare.com/agents/tools/payments/x402/charge-for-mcp-tools/)** | MCP tool pricing on Workers                                                                                                                         | **Deferred** (Autopilot HTTP invoke first)                                                                                                              |

### Payment channels inventory (docs; not live)

| Channel                                                                                                                                                                    | Role for this edge                                                                                                                                                                                                                                                        | Live accept                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **x402 / Monetization Gateway (Path A)**                                                                                                                                   | Phase B **primary** — MG owns 402/settle; Worker forwards `PAYMENT-CONTEXT`                                                                                                                                                                                               | Founder-gated                                                        |
| **MPP** ([overview](https://developers.cloudflare.com/agents/tools/payments/mpp/), [accept](https://developers.cloudflare.com/agents/tools/payments/mpp/accept-payments/)) | Named **peer** channel — cards via Stripe + stablecoins + custom; `WWW-Authenticate: Payment` / `Authorization: Payment`; settle is **payment-method-specific** (e.g. `tempo.charge`), **not** Path B’s x402 facilitator call. **MPP clients → existing x402** is one-way | Founder-gated; do **not** add `mppx` / mpp-proxy while MG is primary |
| **Stripe**                                                                                                                                                                 | Autopilot client rail (WP-23) — not this Worker                                                                                                                                                                                                                           | Founder-gated                                                        |
| **Google AP2**                                                                                                                                                             | Autopilot client rail (WP-54) — Worker must not facilitate                                                                                                                                                                                                                | Founder-gated                                                        |

Channel listing ≠ live enablement.

## Ownership split

| Component                       | Owns                                                                                                                                   | Does not own                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Cloudflare Monetization Gateway | 402 challenge, buyer signature verify, facilitator settle, minting `PAYMENT-CONTEXT`                                                   | Autopilot policy / ledger                       |
| `edge-gateway` Worker           | Strip forged identity; attach origin auth; allowlisted forward; require `PAYMENT-CONTEXT` when `MONETIZATION_GATEWAY_MODE=allowlisted` | Being a facilitator; minting JWTs               |
| `x402-gateway` Worker           | `terrahash-x402.*` health + optional CDP Path B resource server (default-off); MG Path A remains future                                | Origin proxy; homemade facilitator; MG JWT mint |
| Autopilot `nexus-api`           | Origin auth; JWKS verify; entitlement debit; demo profitability invoke                                                                 | On-chain settlement                             |

## Priced resource shape (S6 choice)

Protect **one** path only:

| Field             | Value                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Method + path     | `POST /v1/invocations`                                                                                                                |
| Agent             | `profitability-advisor` (enforced at Autopilot origin)                                                                                |
| Pricing           | Fixed / `exact` (minimum $0.001 / 1,000 atomic units)                                                                                 |
| Audience          | Exact public URL of the protected resource (must match Autopilot `AUTOPILOT_PAYMENT_AUDIENCE`)                                        |
| Internet exposure | **Allowlisted hostname only** — use MG advanced conditions (IP, country, verified bots) so the rule is not open to the whole internet |

Worker path allowlist remains `ORIGIN_PROXY_PATHS=/v1/invocations` (never an open proxy).

## Worker configuration

| Binding / var               | Default           | Role                                                                                                         |
| --------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `ORIGIN_BASE_URL`           | empty             | Autopilot base URL; empty keeps proxy off                                                                    |
| `ORIGIN_AUTH_SECRET`        | unset             | Shared secret → `X-Autopilot-Origin-Auth`                                                                    |
| `ORIGIN_PROXY_PATHS`        | `/v1/invocations` | Path allowlist                                                                                               |
| `MONETIZATION_GATEWAY_MODE` | `stub`            | `stub` = do not require payment header; `allowlisted` = refuse proxy without a compact-JWT `PAYMENT-CONTEXT` |

`allowlisted` is defense-in-depth for a zone where MG already sits in front of
the Worker. It requires a compact JWT shape (three base64url segments) and does
**not** cryptographically verify the JWT or implement x402 challenge/settle.
Autopilot must enable `AUTOPILOT_REQUIRE_PAYMENT_CONTEXT` + JWKS admit before
treating a public origin as paid.

Example `.dev.vars` (local only; never commit secrets):

```text
ORIGIN_BASE_URL=http://127.0.0.1:8000
ORIGIN_AUTH_SECRET=replace-with-a-local-only-shared-secret
ORIGIN_PROXY_PATHS=/v1/invocations
MONETIZATION_GATEWAY_MODE=allowlisted
```

## Example Monetization Gateway rule (Dashboard checklist)

Attach in the Cloudflare Dashboard after beta approval — not via this repo:

1. Domain / hostname: allowlisted staging host only.
2. Receiving wallet: USDC on Base (US seller).
3. URL: the exact `POST /v1/invocations` resource URL (same as Autopilot audience).
4. HTTP methods: include `POST` (MG defaults to `GET`).
5. Scheme: Fixed (`exact`).
6. Price: ≥ $0.001.
7. Audience: Everyone **or** Verified Bots; prefer additional IP/country conditions.
8. Confirm Autopilot origin validates `PAYMENT-CONTEXT` against
   `https://payments.cloudflare.com/certs`.

Illustrative rule intent (not a live API payload):

```json
{
  "hostname": "paid-staging.example.com",
  "method": "POST",
  "path": "/v1/invocations",
  "scheme": "exact",
  "amount_atomic_units": "1000",
  "audience": "verified_bots_or_allowlisted_cidrs",
  "notes": "Do not price the whole zone; keep /healthz and /demo.json free"
}
```

## Founder secrets / access (live acceptance)

1. Monetization Gateway **closed beta** on the Cloudflare account.
2. Eligible **proxied zone** (account/zone eligibility checks).
3. **US receiving wallet**.
4. Ability to create the single allowlisted rule above.
5. Worker secrets: `ORIGIN_AUTH_SECRET`, `ORIGIN_BASE_URL` pointing at
   authenticated Autopilot origin.
6. Autopilot: `AUTOPILOT_REQUIRE_PAYMENT_CONTEXT=true`, matching
   `AUTOPILOT_PAYMENT_AUDIENCE`, `AUTOPILOT_ORIGIN_AUTH_SECRET`.

Public JWKS fetchability does **not** unlock settle.

## Related payment rails (planning; not implemented here)

| Rail                            | Edge ownership                                                                                                                                             | Notes                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **x402 / Monetization Gateway** | MG owns 402 + settle; Worker forwards `PAYMENT-CONTEXT`                                                                                                    | Founder Phase B primary                                                    |
| **x402-hono / CDP Path B**      | Worker gates payment and calls CDP facilitator (resource server, not facilitator)                                                                          | Interim on x402 hostname while MG closed beta; not Autopilot origin MG JWT |
| **MPP (`mppx` / mpp-proxy)**    | Named peer channel; Worker/MCP tool gates payment; verify/settle is **payment-method-specific** (e.g. `tempo.charge`) — not Path B’s x402 facilitator call | Channel-listed; live accept founder-gated; not Phase B primary             |
| **Stripe**                      | Typically Autopilot origin / webhook — not this Worker                                                                                                     | Autopilot WP-23                                                            |
| **Google AP2**                  | May later validate or forward mandate/receipt proofs into origin admission; Worker must **not** become an AP2 facilitator                                  | Autopilot WP-54; client admission only; not autonomous treasury            |

Live Stripe/AP2/MPP/x402 settlement remains founder-gated. Entitlement ledger lives in
Autopilot (`packages/entitlement`), not in this Worker.

## Explicit non-goals

- Homemade on-chain facilitator in the Worker (or inventing AP2 facilitation)
- Treating Path B as Autopilot origin MG `PAYMENT-CONTEXT` (Path B is an
  interim resource server on `terrahash-x402.*` that delegates verify/settle to
  **Coinbase CDP**; it does not mint MG JWTs for nexus entitlement)
- Enabling live MPP `mppx` / mpp-proxy accept in this Worker without founder
  approval, or treating MPP as Autopilot’s Phase B primary seller path (MPP is
  a **named** payment channel; verify/settle is **payment-method-specific**,
  e.g. `tempo.charge` — do **not** model it as Path B’s external x402
  facilitator, and it does not mint MG `PAYMENT-CONTEXT`)
- Implementing Stripe Checkout inside the Worker
- ANP / AgentConnect payment or discovery as an MVP edge feature
- Opening `workers_dev` / public DNS as part of S6
- Live Luxor data plane
- Pricing MCP `paidTool` in this slice (HTTP invoke chosen)
- Autonomous treasury, trading, withdrawals, or facility control

## S7 follow-on

Controlled public hostname runbooks, rollback, and founder go-live checklist:
[`controlled-public-origin.md`](./controlled-public-origin.md). S7 does not
invent a green live MG settle.
