# Controlled public origin (S7)

**Status:** Docs + fail-closed Worker defaults. This repository does **not**
register public DNS, buy zones, or enable Monetization Gateway beta. Live settle
remains founder-blocked (see [`monetization-gateway.md`](./monetization-gateway.md)).

## Goal

Expose a **deliberately chosen**, tightly allowlisted hostname in front of:

```text
Client
  → (optional) Monetization Gateway 402 / verify / settle
  → edge-gateway Worker
       • /healthz + /demo.json local
       • allowlisted POST /v1/invocations only when ORIGIN_BASE_URL is set
       • strip forged identity; attach X-Autopilot-Origin-Auth
       • EDGE_PRINCIPAL_ID=public-edge for S7 policy principal
       • MONETIZATION_GATEWAY_MODE=allowlisted → require PAYMENT-CONTEXT
  → Autopilot nexus-api (authenticated origin)
```

## Safe-by-default (committed config)

| Knob                        | Committed default        | Meaning                                                                                        |
| --------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `workers_dev`               | `false`                  | No accidental `*.workers.dev` public URL                                                       |
| `ORIGIN_BASE_URL`           | `""` (local/sketch only) | Proxy off → invoke paths 404; **production omits this var** so Dashboard keeps the live origin |
| `keep_vars`                 | `true`                   | Dashboard-only vars survive Wrangler deploy                                                    |
| `MONETIZATION_GATEWAY_MODE` | `stub`                   | Do not require PAYMENT-CONTEXT until allowlisted                                               |
| `ORIGIN_PROXY_PATHS`        | `/v1/invocations`        | Never an open proxy                                                                            |
| `EDGE_PRINCIPAL_ID`         | `local`                  | Loopback/S4 demos; set `public-edge` for S7                                                    |

CI `production` deploys script `terrahash-edge-gateway-public-staging` (see
[`runbooks/deployment.md`](./runbooks/deployment.md)).

Unauthenticated public traffic cannot reach Autopilot through this Worker
unless secrets and origin URL are explicitly configured.

## Enablement (operator)

1. Keep `workers_dev=false`. Attach a **custom domain / route** for
   **`api.rynocrypto.com`** only (Dashboard or Wrangler deploy — not applied
   from this prepare PR). DNS is provisional until Elvis authorizes retarget.
2. Set Worker secrets (never commit):
   - `ORIGIN_AUTH_SECRET` — matches Autopilot `AUTOPILOT_ORIGIN_AUTH_SECRET`
   - `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` — Access service token
     for `origin.api.rynocrypto.com` (Service Auth policy must include the
     token). Omit both only for loopback; Access-gated origins need both.
   - `ORIGIN_BASE_URL` — **leave empty until** Tunnel origin is verified
     **and** Access service-token path returns non-login responses. Never LB11.
   - `EDGE_PRINCIPAL_ID=public-edge` (already committed for `public-staging`)
   - `MONETIZATION_GATEWAY_MODE=allowlisted` (already committed for `public-staging`)
3. Align Autopilot payment audience to the **exact** public resource URL
   (`https://api.rynocrypto.com/v1/invocations` when MG is attached).
4. Attach one MG rule for `POST /v1/invocations` with allowlist conditions
   (IP / country / verified bots) — not open internet (E6, separate).
5. Confirm Autopilot policy allows `public-edge` → `profitability-advisor` only
   and still denies `execute_payment` / `publish_agent_card`.

Illustrative staging vars (names only; `ORIGIN_BASE_URL` stays empty in git):

```text
# After Tunnel + Access service-token verify only:
ORIGIN_BASE_URL=https://origin.api.rynocrypto.com
ORIGIN_AUTH_SECRET=replace-with-shared-secret
CF_ACCESS_CLIENT_ID=replace-with-access-service-token-client-id
CF_ACCESS_CLIENT_SECRET=replace-with-access-service-token-client-secret
ORIGIN_PROXY_PATHS=/v1/invocations
EDGE_TENANT_ID=local
EDGE_PRINCIPAL_ID=public-edge
MONETIZATION_GATEWAY_MODE=allowlisted
```

## Rollback

1. Remove the custom DNS / Worker route for the public hostname.
2. Set `ORIGIN_BASE_URL=""` (redeploy) so proxy returns 404.
3. Set `MONETIZATION_GATEWAY_MODE=stub` if MG defense-in-depth should relax
   locally (does not undo Autopilot payment flag).
4. Detach the Monetization Gateway Dashboard rule.
5. Rotate `ORIGIN_AUTH_SECRET` if exposure is suspected.

See also [`runbooks/rollback.md`](./runbooks/rollback.md) for Worker version
rollback mechanics (does not revert DNS/MG state).

## Founder must still do (go-live)

Exact checklist — code merge does not complete these:

1. Monetization Gateway **closed beta** on the Cloudflare account.
2. Eligible **proxied zone** and **US receiving wallet** (USDC on Base).
3. Register / point the staging hostname (DNS) at the Worker.
4. Create the single allowlisted MG rule for `POST /v1/invocations`.
5. Deploy matching Worker + Autopilot secrets; keep nexus off the public
   internet (tunnel / private network).
6. Smoke: unauth → reject; paid metered demo invoke; no live Luxor claim.

## Explicit non-goals

- LibreChat / Autopilot Nexus UI
- Stripe
- Live Luxor data plane
- Open unmetered invoke
- Facilitator implementation inside this Worker
- Enabling `workers_dev` or widening `ORIGIN_PROXY_PATHS`
- Claiming live MG settle from offline tests

## Tunnel prepare (no apply)

For Autopilot MVP Tunnel + Q5 hostname prepare (Worker first → MCP/A2A → BTC
Insights; no LB11 public product origin), see
[autopilot-tunnel-public-prepare.md](./autopilot-tunnel-public-prepare.md).
Canonical ownership and T1 edge-only proposal live in `terrahash-terraform`.
