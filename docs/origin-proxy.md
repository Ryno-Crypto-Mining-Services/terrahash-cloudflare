# Authenticated Autopilot origin proxy (S4 / WP-19 subset)

## Trust model

```text
Client
  │  may send forged X-Autopilot-* / Authorization / PAYMENT-CONTEXT
  ▼
terrahash-cloudflare edge-gateway Worker
  • serves /healthz and /demo.json locally
  • optional allowlisted proxy to Autopilot nexus-api
  • strips untrusted identity headers (incl. client CF-Access-*)
  • attaches X-Autopilot-Origin-Auth (shared secret)
  • optionally attaches CF-Access-Client-Id / CF-Access-Client-Secret
  • may forward PAYMENT-CONTEXT unchanged (origin verifies JWT)
  • does NOT implement x402 challenge/verify/settle
  ▼
Access (when ORIGIN_BASE_URL is an Access-gated Tunnel hostname)
  • Service Auth policy must include the Worker service token
  ▼
Autopilot nexus-api (authenticated origin)
  • loopback → local TrustedContext demos
  • non-loopback → require matching origin auth secret
```

Cloudflare **Monetization Gateway** owns 402 + facilitator settlement.
This Worker is a thin admission/routing edge, not a homemade facilitator.
See [`monetization-gateway.md`](./monetization-gateway.md) for the S6 paid path.

Access-gated Tunnel origins (E7 `origin.api.rynocrypto.com`) need an Access
**service token** on the Worker — not an Access Bypass. Design and Elvis
steps live in the Project store doc `e7-worker-access-origin-design.md`.

The Worker strips `Set-Cookie` and `cf-access-*` from upstream responses so
Access session cookies cannot leak to public clients. Elvis should also
enable Zero Trust **Strict service token authentication** (Dashboard only;
agents do not flip org settings) so Access itself does not mint
`CF_Authorization` on service-token success for pre-2026-10-05 orgs.

## Configuration (names only)

| Binding / var                          | Default             | Role                                                                                                                                                             |
| -------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORIGIN_BASE_URL`                      | empty               | When empty, proxy is off (404). Set to Autopilot base URL to enable.                                                                                             |
| `ORIGIN_AUTH_SECRET`                   | unset (`.dev.vars`) | Shared secret sent as `X-Autopilot-Origin-Auth`.                                                                                                                 |
| `CF_ACCESS_CLIENT_ID`                  | unset (secret)      | Access service-token Client ID → `CF-Access-Client-Id`. Pair with secret; both or neither.                                                                       |
| `CF_ACCESS_CLIENT_SECRET`              | unset (secret)      | Access service-token Client Secret → `CF-Access-Client-Secret`. Required with Client ID for Access-gated origins.                                                |
| `ORIGIN_PROXY_PATHS`                   | `/v1/invocations`   | Comma-separated allowlist; never an open proxy.                                                                                                                  |
| `EDGE_TENANT_ID` / `EDGE_PRINCIPAL_ID` | `local`             | Stub claims attached only after strip (Phase 1 policy).                                                                                                          |
| `MONETIZATION_GATEWAY_MODE`            | `stub`              | `stub` forwards optional `PAYMENT-CONTEXT`; `allowlisted` refuses proxy without it (defense-in-depth). Live MG rules are Dashboard/zone config, not Worker code. |

Only HTTPS origins are accepted except for loopback hosts (`localhost`,
`.localhost`, `127.0.0.0/8`, and `::1`) used in local development. The default
path allowlist applies only when `ORIGIN_PROXY_PATHS` is omitted; an invalid
explicit value disables proxy paths. Incoming proxy request bodies are limited
to 1 MiB and receive `413` when they exceed that byte-counted limit.

## S7 controlled public origin

Public hostname enablement is **operator-driven** and fail-closed by default
(`ORIGIN_BASE_URL` empty, `workers_dev=false`). For the staging checklist,
rollback, and `public-edge` principal alignment see
[`controlled-public-origin.md`](./controlled-public-origin.md).

## Explicit non-goals

- Automatic public DNS / `workers_dev` enablement from committed defaults
- Implementing x402 challenge/settle inside the Worker
- Claiming live MG settle without closed-beta credentials
- Minting `PAYMENT-CONTEXT`
- IdP JWT validation (document placeholder; Autopilot WP-21 full)
- Arbitrary URL proxying
