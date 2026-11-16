# x402 Worker cutover and legacy retirement

**Goal:** Replace live legacy `terrahash-x402-worker-production` with repo-owned
`terrahash-x402-gateway-production`, then delete the legacy Worker and complete
CDP key revocation (Elvis-only). Elvis authorized retirement (legacy not in use).

## Attribution (live cutover)

| Who                           | Action                                                                                                                        | When                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Elvis**                     | Authorized replace + remove of unused legacy Worker                                                                           | 2026-11-15 (task auth)                                      |
| **Cloud agent** `bc-1f4205ed` | Deployed `terrahash-x402-gateway-production`, retargeted DNS CNAME, deleted legacy script via Cloudflare MCP (Proton account) | **2026-11-15 ~19:37 America/Denver** (2026-11-16 02:37 UTC) |

**Live cutover record:** Replacement deployed, DNS CNAME retargeted, legacy
script deleted. workers.dev `/healthz` verified. Proxied custom-hostname curl may
still see Bot Fight Mode challenges — browser check if needed. Steps below remain
as the operator record / re-run guide. **CDP console revocation remains open for
Elvis** (step 4) — agents must not revoke.

**Do not touch:**

| Hostname / surface                                                      | Why                    |
| ----------------------------------------------------------------------- | ---------------------- |
| `rynocrypto.com` / `www.rynocrypto.com`                                 | Site reverse-proxy     |
| `api.rynocrypto.com`                                                    | Autopilot edge-gateway |
| `origin.api.rynocrypto.com`                                             | Tunnel nexus origin    |
| `mcp.rynocrypto.com` / `a2a.rynocrypto.com` / `insights.rynocrypto.com` | Tunnel product slots   |

**MG note:** Cutover deploys a **health stub** only.
`MONETIZATION_GATEWAY_MODE=stub`. Billable settlement stays gated until MG beta,
US wallet, and an allowlisted rule are founder-approved separately. Path B / CDP
facilitator is retired for this hostname.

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

Deleting the script removes its Cloudflare bindings
(`CDP_API_KEY`, `CDP_API_SECRET`, `CDP_FACILITATOR_ENDPOINT`, `PAY_TO_ADDRESS`).
That does **not** revoke the key at the CDP issuer — continue to step 4.

## 4) Revoke legacy CDP credentials (Elvis only — required)

Path B is retired for this surface. **Revoke** the Coinbase Developer Platform
API key that backed the deleted Worker. Do **not** leave revocation optional.

| Binding name on deleted Worker | Role                                                         |
| ------------------------------ | ------------------------------------------------------------ |
| `CDP_API_KEY`                  | CDP API key id                                               |
| `CDP_API_SECRET`               | CDP API key secret                                           |
| `CDP_FACILITATOR_ENDPOINT`     | Facilitator URL binding (not a key; discard)                 |
| `PAY_TO_ADDRESS`               | Receiving address binding (not a CDP key; review separately) |

**Operator (Elvis):**

1. Open the CDP / Coinbase developer console for the project that issued the key.
2. Locate the API key that matched the deleted Worker’s `CDP_API_KEY` /
   `CDP_API_SECRET` pair.
3. **Revoke / delete** that API key.
4. Confirm no other live consumer still needs it (inventory below).
5. Record date/time of revocation in this runbook or the Project status doc.

**Agents must not revoke.** Console access and revocation are Elvis-only.

### Inventory — other places that might still hold that CDP key

Checked 2026-11-16 (names only; no secret values read beyond prior Worker
binding names):

| Surface                                                                                                      | Finding                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers (Proton account)                                                                          | Legacy script deleted; replacement `terrahash-x402-gateway-production` has **no** CDP bindings                              |
| `terrahash-cloudflare` source / Wrangler / `.github` workflows                                               | **No** `CDP_*` / Coinbase API secrets referenced                                                                            |
| GitHub Actions secrets (this repo)                                                                           | Deploy path uses Cloudflare API token via BWS / env — **not** CDP                                                           |
| Bitwarden Secrets projects (`terrahash-terraform`, `terrahash-autopilot`, `terrahash-prod`, `terrahash-dev`) | **No** secret keys named CDP / Coinbase / `PAY_TO` / facilitator (list-by-name)                                             |
| `terrahash-autopilot`                                                                                        | Path A MG + entitlement only; `apps/x402-gateway` health stub; **no** CDP env wiring found                                  |
| Other Workers on the account                                                                                 | Unrelated scripts remain; none were the legacy x402 Path B host — spot-check if any personal Worker reused the same CDP key |

If Elvis finds the same CDP key reused outside this legacy Worker, revoke only
after confirming those consumers are retired or re-keyed.

## 5) Optional: remove the DNS name entirely

If the hostname is unused and should disappear (Elvis may choose this instead
of retarget):

1. Delete DNS record `terrahash-x402.rynocrypto.com`
2. Delete legacy Worker as above (if not already)
3. Complete step 4 (CDP revoke)
4. Keep the new `terrahash-x402-gateway-production` script for later MG attach,
   or delete it too if unused

## Rollback

1. Do **not** restore `terrahash-x402-worker-production` / Path B CDP facilitator
   unless Elvis explicitly re-approves Path B
2. Or point DNS back only if a previous workers.dev target still exists
3. Never retarget apex / www / Autopilot Tunnel hostnames as part of rollback

## Explicit non-actions

- No MG live rule / settle enablement
- No Autopilot Tunnel hostname changes
- No apex / www DNS changes
- No edge-gateway `ORIGIN_BASE_URL` changes
- No CDP key revocation by agents (Elvis-only console step)
