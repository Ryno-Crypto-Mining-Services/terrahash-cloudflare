# x402 Worker cutover and legacy retirement

**Goal:** Replace live legacy `terrahash-x402-worker-production` with repo-owned
`terrahash-x402-gateway-production`, then delete the legacy Worker and its CDP
secrets. Elvis authorized retirement (legacy not in use).

**Live cutover (2026-11-16):** Replacement deployed, DNS CNAME retargeted, legacy
script deleted. workers.dev `/healthz` verified. Proxied custom-hostname curl may
still see Bot Fight Mode challenges — browser check if needed. Steps below remain
as the operator record / re-run guide.

**Do not touch:**

| Hostname / surface                                                      | Why                    |
| ----------------------------------------------------------------------- | ---------------------- |
| `rynocrypto.com` / `www.rynocrypto.com`                                 | Site reverse-proxy     |
| `api.rynocrypto.com`                                                    | Autopilot edge-gateway |
| `origin.api.rynocrypto.com`                                             | Tunnel nexus origin    |
| `mcp.rynocrypto.com` / `a2a.rynocrypto.com` / `insights.rynocrypto.com` | Tunnel product slots   |

**MG note:** Cutover deploys a **health stub** only.
`MONETIZATION_GATEWAY_MODE=stub`. Billable settlement stays gated until MG beta,
US wallet, and an allowlisted rule are founder-approved separately.

## Preflight

| Item              | Value                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Zone              | `rynocrypto.com` / `3e37525faa29709ca15b87f739c881cb`                                                       |
| Account           | `e6537b26b3f9444de8e670aa4442fd6e` (Elvis.nuno@proton.me)                                                   |
| Workers subdomain | `elvis-nuno`                                                                                                |
| Legacy DNS        | `terrahash-x402.rynocrypto.com` CNAME → `terrahash-x402-worker-production.elvis-nuno.workers.dev` (proxied) |
| Legacy Worker     | `terrahash-x402-worker-production` (`REQUIRE_PAYMENT=true`, CDP secrets)                                    |
| Replacement       | `terrahash-x402-gateway-production`                                                                         |

Token needs Workers Scripts Edit + Zone DNS Edit on that account/zone.

## 1) Deploy the replacement

From repo root (after merge or from this branch with approval):

```sh
export CLOUDFLARE_API_TOKEN=...   # Proton account token; do not paste into chat
export CLOUDFLARE_ACCOUNT_ID=e6537b26b3f9444de8e670aa4442fd6e
npm ci
npm run deploy -w @terrahash/x402-gateway -- --env production
```

Expected workers.dev URL:

`https://terrahash-x402-gateway-production.elvis-nuno.workers.dev`

Smoke:

```sh
curl -fsS https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/healthz
# {"status":"ok","service":"x402-gateway","monetization_gateway_mode":"stub"}
```

Confirm closed paths return 404:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/payments
# 404
```

## 2) Retarget DNS only for the x402 hostname

Update the existing DNS record (id `06040bc4d9f53609c4b5df7f2399707f` as of
2026-11-16 discovery; re-fetch if drifted):

| Field   | New value                                                  |
| ------- | ---------------------------------------------------------- |
| Type    | CNAME                                                      |
| Name    | `terrahash-x402`                                           |
| Content | `terrahash-x402-gateway-production.elvis-nuno.workers.dev` |
| Proxied | true                                                       |

Dashboard: DNS → `terrahash-x402.rynocrypto.com` → edit content.  
API sketch:

```sh
# Zone 3e37525faa29709ca15b87f739c881cb — PATCH the CNAME content only
curl -X PATCH "https://api.cloudflare.com/client/v4/zones/3e37525faa29709ca15b87f739c881cb/dns_records/06040bc4d9f53609c4b5df7f2399707f" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"content":"terrahash-x402-gateway-production.elvis-nuno.workers.dev"}'
```

Verify:

```sh
curl -fsS https://terrahash-x402.rynocrypto.com/healthz
```

## 3) Delete the legacy Worker

After `/healthz` on the custom hostname returns the new stub payload:

```sh
npx wrangler delete terrahash-x402-worker-production --force
# or Dashboard → Workers → terrahash-x402-worker-production → Delete
```

API:

```sh
curl -X DELETE \
  "https://api.cloudflare.com/client/v4/accounts/e6537b26b3f9444de8e670aa4442fd6e/workers/scripts/terrahash-x402-worker-production"
```

Deleting the script removes its bindings (`CDP_API_KEY`, `CDP_API_SECRET`,
`CDP_FACILITATOR_ENDPOINT`, `PAY_TO_ADDRESS`, etc.). Rotate those CDP
credentials in the issuer console if they may have been exposed historically.

## 4) Optional: remove the DNS name entirely

If the hostname is unused and should disappear (Elvis may choose this instead
of retarget):

1. Delete DNS record `terrahash-x402.rynocrypto.com`
2. Delete legacy Worker as above
3. Keep the new `terrahash-x402-gateway-production` script for later MG attach,
   or delete it too if unused

## Rollback

1. Re-deploy or restore `terrahash-x402-worker-production` only if still needed
   (prefer **not** — Path B / CDP facilitator is retired)
2. Or point DNS back only if a previous workers.dev target still exists
3. Never retarget apex / www / Autopilot Tunnel hostnames as part of rollback

## Explicit non-actions

- No MG live rule / settle enablement
- No Autopilot Tunnel hostname changes
- No apex / www DNS changes
- No edge-gateway `ORIGIN_BASE_URL` changes
