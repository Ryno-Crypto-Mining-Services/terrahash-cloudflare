# x402 gateway Worker (CDP Path B interim / MG Path A future)

**Status:** Replacement for the legacy dashboard Worker
`terrahash-x402-worker-production`. Implemented in this repository as
`apps/x402-gateway`.

While Cloudflare Monetization Gateway remains **closed beta**, this Worker
supports **Coinbase CDP Path B** (resource server + CDP facilitator). Path B is
**default-off** (`X402_SETTLE_MODE=stub`). MG Path A remains the future Phase B
primary settle design (`MONETIZATION_GATEWAY_MODE=stub` until founder-enabled).

## What this Worker is

| Concern                                             | Owner                                                                            |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| Interim 402 / verify / settle on `terrahash-x402.*` | **CDP Path B** — this Worker as resource server; Coinbase CDP hosted facilitator |
| Future zone 402 / settle / `PAYMENT-CONTEXT` mint   | Cloudflare **Monetization Gateway** (Path A) — not this Worker                   |
| Autopilot paid invoke + origin auth                 | `apps/edge-gateway` → nexus origin                                               |
| Entitlement ledger                                  | Autopilot `packages/entitlement`                                                 |
| Free health                                         | `GET /healthz`                                                                   |

## Modes

| `X402_SETTLE_MODE`        | Secrets    | Behavior                                                     |
| ------------------------- | ---------- | ------------------------------------------------------------ |
| `stub` (Wrangler default) | any        | Health only; `/v1/paid/ping` → 404; **no settle**            |
| `cdp`                     | incomplete | Health reports `path_b_armed: false`; `/v1/paid/ping` → 503  |
| `cdp`                     | complete   | `GET /v1/paid/ping` gated by x402 exact USDC on Base via CDP |

Deploy is safe without secrets. **Elvis must set Cloudflare Worker secrets +
USDC Base wallet before arming settle.** Live settle is not authorized by
deploy alone.

## Secrets (Worker secrets — never Wrangler vars / never commit)

| Binding                    | Role                                                              |
| -------------------------- | ----------------------------------------------------------------- |
| `CDP_API_KEY`              | CDP API key id (alias `CDP_API_KEY_ID`)                           |
| `CDP_API_SECRET`           | CDP API key secret (alias `CDP_API_KEY_SECRET`)                   |
| `CDP_FACILITATOR_ENDPOINT` | Optional; default `https://api.cdp.coinbase.com/platform/v2/x402` |
| `PAY_TO_ADDRESS`           | USDC receiving wallet on Base (`0x…`)                             |

If the legacy CDP key was **revoked** after the prior Worker deletion:
**mint/rotate** a new CDP API key, then put the new secrets on this script.

## What this Worker is not

- Not a homemade on-chain facilitator (verify/settle stay on CDP)
- Not an unprotected paid-origin bypass (`ORIGIN_BASE_URL` is forbidden)
- Not Autopilot `api` / `mcp` / `a2a` / `insights` / `origin.api`
- Not the site reverse-proxy for `rynocrypto.com` / `www`
- Not an MG `PAYMENT-CONTEXT` mint (Path B does not replace Autopilot origin MG trust)

## Wrangler names

| Env             | Worker script name                  | Account                            |
| --------------- | ----------------------------------- | ---------------------------------- |
| local (default) | `terrahash-x402-gateway-local`      | none / dry-run                     |
| staging         | `terrahash-x402-gateway-staging`    | `e6537b26b3f9444de8e670aa4442fd6e` |
| production      | `terrahash-x402-gateway-production` | `e6537b26b3f9444de8e670aa4442fd6e` |

Staging/production set `workers_dev: true` so DNS can CNAME to
`*.elvis-nuno.workers.dev`.

## Local commands

```sh
npm ci
npm run test -w @terrahash/x402-gateway
npm run build -w @terrahash/x402-gateway
npm run deploy -w @terrahash/x402-gateway -- --env production
```

## Cutover / arm Path B

See [`docs/runbooks/x402-cutover.md`](./runbooks/x402-cutover.md).
