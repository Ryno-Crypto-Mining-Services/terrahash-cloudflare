# x402 gateway Worker (MG Path A stub)

**Status:** Replacement for the legacy dashboard Worker
`terrahash-x402-worker-production`. Implemented in this repository as
`apps/x402-gateway`. **Monetization Gateway settle remains founder-gated** —
`MONETIZATION_GATEWAY_MODE=stub` in every Wrangler env.

## What this Worker is

| Concern                                    | Owner                                                          |
| ------------------------------------------ | -------------------------------------------------------------- |
| Zone 402 / settle / `PAYMENT-CONTEXT` mint | Cloudflare **Monetization Gateway** (Path A) — not this Worker |
| Autopilot paid invoke + origin auth        | `apps/edge-gateway` → nexus origin                             |
| Entitlement ledger                         | Autopilot `packages/entitlement`                               |
| This Worker                                | `GET /healthz` only; default-deny elsewhere                    |

Aligned with Autopilot `apps/x402-gateway` (Python health stub): payment routes
stay absent. This Cloudflare Worker is the public edge placeholder for the
`terrahash-x402.rynocrypto.com` hostname until MG is explicitly enabled.

## What this Worker is not

- Not Path B (`x402-hono` / x402-proxy / Coinbase CDP facilitator)
- Not an unprotected paid-origin bypass (`ORIGIN_BASE_URL` is forbidden)
- Not Autopilot `api` / `mcp` / `a2a` / `insights` / `origin.api`
- Not the site reverse-proxy for `rynocrypto.com` / `www`

## Wrangler names

| Env             | Worker script name                  | Account                            |
| --------------- | ----------------------------------- | ---------------------------------- |
| local (default) | `terrahash-x402-gateway-local`      | none / dry-run                     |
| staging         | `terrahash-x402-gateway-staging`    | `e6537b26b3f9444de8e670aa4442fd6e` |
| production      | `terrahash-x402-gateway-production` | `e6537b26b3f9444de8e670aa4442fd6e` |

Staging/production set `workers_dev: true` so DNS can CNAME to
`*.elvis-nuno.workers.dev` (same pattern as the legacy Worker).

## Local commands

```sh
npm ci
npm run test -w @terrahash/x402-gateway
npm run build -w @terrahash/x402-gateway
npm run deploy -w @terrahash/x402-gateway -- --env production
```

Deploy requires a Cloudflare API token scoped to the Proton zone account.
Live settle is **not** enabled by deploy.

## Cutover

See [`docs/runbooks/x402-cutover.md`](./runbooks/x402-cutover.md) for DNS
retarget and legacy Worker deletion.
