# x402 Worker cutover, CDP Path B restore, and MG Path A future

**Goal:** Keep repo-owned `terrahash-x402-gateway-production` reachable on
**canonical** `x402.rynocrypto.com` (Workers custom domain; `workers_dev`
stays on). Legacy `terrahash-x402.rynocrypto.com` is not the customer brand
URL (historically **522**). While MG is closed beta, arm **Coinbase CDP
Path B** (default-off until secrets). MG Path A remains the future primary.

Public-hostname apply steps and Elvis OK asks:
[`docs/runbooks/x402-public-hostname.md`](./x402-public-hostname.md).

## Attribution (legacy replacement cutover)

| Who                           | Action                                                                                                                        | When                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Elvis**                     | Authorized replace + remove of unused legacy Worker                                                                           | 2026-11-15 (task auth)                                      |
| **Cloud agent** `bc-1f4205ed` | Deployed `terrahash-x402-gateway-production`, retargeted DNS CNAME, deleted legacy script via Cloudflare MCP (Proton account) | **2026-11-15 ~19:37 America/Denver** (2026-11-16 02:37 UTC) |
| **Elvis**                     | Authorized CDP Path B restore while MG closed beta (prefs / TA-177)                                                           | 2026-11-15 / 2026-11-16                                     |

**Do not touch:**

| Hostname / surface                                                      | Why                    |
| ----------------------------------------------------------------------- | ---------------------- |
| `rynocrypto.com` / `www.rynocrypto.com`                                 | Site reverse-proxy     |
| `api.rynocrypto.com`                                                    | Autopilot edge-gateway |
| `origin.api.rynocrypto.com`                                             | Tunnel nexus origin    |
| `mcp.rynocrypto.com` / `a2a.rynocrypto.com` / `insights.rynocrypto.com` | Tunnel product slots   |

**Settle note:** **Production** checked-in Wrangler vars pin the live Base
mainnet CDP arm (`X402_SETTLE_MODE=cdp`, `X402_NETWORK=eip155:8453`,
`X402_MAINNET_OPT_IN=true`, paid MCP + session settle + entitlement report
`true`, product flags still `false`, `MONETIZATION_GATEWAY_MODE=stub`) so a
config-keyed deploy cannot disarm the paid route (TA-239: `--keep-vars`
still uploads keys present in `wrangler.json`). **Staging** pins the live
Sepolia CDP arm (`cdp` / `eip155:84532` / ping `$0.001` / dual product
flags `true`). Merging those defaults does **not** deploy; **Elvis yes** is
still required before any staging or production apply. Billable CDP settle
needs Worker secrets + wallet (already present on live production). Bazaar
indexing and retail Coinbase MCP curated admission require separate authorized
steps (see `docs/runbooks/x402-opt-in-verification.md`). MG Path A stays
future/gated.

### Wrangler `--keep-vars` caveat

`--keep-vars` does **not** preserve dashboard/runtime values for keys that
also appear in `wrangler.json`. It only skips deleting vars absent from
config; config-defined keys are still uploaded on deploy. That is why
staging checked-in defaults must match the intended Sepolia CDP arm, and
production checked-in defaults must match the live Base-mainnet paid-MCP
arm — a code-only deploy otherwise resets those keys to whatever is in
`wrangler.json`.

## Preflight

| Item              | Value                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Zone              | `rynocrypto.com` / `3e37525faa29709ca15b87f739c881cb`                                                       |
| Account           | `e6537b26b3f9444de8e670aa4442fd6e` (Elvis.nuno@proton.me)                                                   |
| Workers subdomain | `elvis-nuno`                                                                                                |
| Canonical public  | `x402.rynocrypto.com` → Workers **custom domain** on `terrahash-x402-gateway-production` (`workers_dev` on) |
| Legacy brand DNS  | `terrahash-x402.rynocrypto.com` (do not treat as canonical; may still be 522)                               |
| Worker            | `terrahash-x402-gateway-production`                                                                         |

## 1) Deploy Path B-capable Worker (production pins live CDP)

```sh
export CLOUDFLARE_API_TOKEN=...   # Proton account token; do not paste into chat
export CLOUDFLARE_ACCOUNT_ID=e6537b26b3f9444de8e670aa4442fd6e
npm ci
npm run deploy -w @terrahash/x402-gateway -- --env production
```

Smoke (`/healthz` omits credential/arming booleans such as `path_b_armed`):

```sh
curl -fsS https://terrahash-x402-gateway-production.elvis-nuno.workers.dev/healthz
# expect x402_settle_mode=cdp, monetization_gateway_mode=stub
```

## 2) Canonical public hostname

Prefer Workers **Custom Domain** `x402.rynocrypto.com` on
`terrahash-x402-gateway-production` (auto DNS + cert). Keep
`workers_dev=true`. See
[`x402-public-hostname.md`](./x402-public-hostname.md) — **Elvis OK required**
before any Cloudflare mutate; Dashboard attach preferred over redeploy.

Legacy record (not canonical):

| Field   | Value                                                                     |
| ------- | ------------------------------------------------------------------------- |
| Type    | CNAME / proxied                                                           |
| Name    | `terrahash-x402`                                                          |
| Content | historically → `terrahash-x402-gateway-production.elvis-nuno.workers.dev` |
| Status  | may still **522**; separate repair if still needed                        |

## 3) Legacy Worker

Legacy `terrahash-x402-worker-production` was **deleted**. Do not recreate it.

## 4) CDP credentials — mint/rotate if revoked (Elvis only)

The cutover runbook previously required **revoking** the CDP API key that
backed the deleted legacy Worker. That revoke may or may not have been done.

| Binding                    | Role                                       |
| -------------------------- | ------------------------------------------ |
| `CDP_API_KEY`              | CDP API key id                             |
| `CDP_API_SECRET`           | CDP API key secret                         |
| `CDP_FACILITATOR_ENDPOINT` | Facilitator URL (default CDP v2 x402 path) |
| `PAY_TO_ADDRESS`           | USDC Base receiving address                |

**Operator (Elvis):**

1. Open the Coinbase Developer Platform console.
2. If the legacy key was **revoked** (or is missing/unknown): **mint a new**
   CDP API key (or rotate). Do not reuse a revoked key.
3. If the legacy key was **not** revoked and is still trusted: you may reuse it
   after confirming no other unintended consumers remain.
4. Confirm / create a **USDC on Base** receiving wallet → `PAY_TO_ADDRESS`.
5. Set Worker secrets (names only; never paste values into chat/git):

```sh
npx wrangler secret put CDP_API_KEY --name terrahash-x402-gateway-production
npx wrangler secret put CDP_API_SECRET --name terrahash-x402-gateway-production
npx wrangler secret put PAY_TO_ADDRESS --name terrahash-x402-gateway-production
# optional:
npx wrangler secret put CDP_FACILITATOR_ENDPOINT --name terrahash-x402-gateway-production
```

6. Arm Path B only after secrets are set — change production
   `X402_SETTLE_MODE` from `stub` to `cdp` (Wrangler var update + redeploy) with
   explicit founder OK. For Base mainnet (`eip155:8453`) also set
   `X402_MAINNET_OPT_IN=true`. Prefer Sepolia (`eip155:84532`) for first live
   tests. **Do not enable live settle casually.**
7. Bazaar: diagnostic `/v1/paid/ping` does not declare discovery metadata, so
   settling it does not catalog that URL. Paid MCP btc-insights still declares
   per-tool metadata on `x402.rynocrypto.com`. Indexing remains external and
   needs a successful CDP settle (authorized separately). Do not settle here.
8. Production product HTTP: Gate B1 removes the Base-mainnet code hard-close so
   dual `X402_PRODUCT_*` flags + `X402_MAINNET_OPT_IN` can unpaid-**402** on
   `eip155:8453`. Checked-in Wrangler production vars may still pin product
   flags false; live arm + **B3 deploy OK** remain separate from the code PR.
   Staging checked-in Wrangler defaults pin dual product flags true (TA-239);
   Option B only; HI fields still forbidden.
9. Production paid MCP: code unlock (Q4) admits Base mainnet session
   challenge/settle when `X402_PAID_MCP_*` flags + `X402_MAINNET_OPT_IN` + CDP
   resolve (mirrors product Gate B1). Overlay remaps `btc-insights` row network
   to Worker `X402_NETWORK` and paid MCP Exact to `$0.005` (5000 atomic) on
   mainnet; keep diagnostic ping at `$0.001` for Exact isolation (product at
   `$0.01` stays distinct from per-call MCP). Checked-in Wrangler MCP flags stay
   false; **Q4 C3–C6 PATCH + separate deploy OK** remain separate from the code
   PR. **Do not settle** from the unlock PR.

**Agents must not mint, revoke, or paste CDP secrets.**

### Inventory — other places that might hold CDP material

Checked 2026-11-16 (names only); re-check before arming:

| Surface                                       | Finding                                                               |
| --------------------------------------------- | --------------------------------------------------------------------- |
| Cloudflare Workers (Proton account)           | Replacement script has **no** CDP secrets until Elvis puts them       |
| `terrahash-cloudflare` source / Wrangler vars | Binding **names** only; values forbidden in vars                      |
| GitHub Actions                                | Deploy uses Cloudflare API token via BWS — **not** CDP                |
| Bitwarden Secrets projects                    | Prior list-by-name found no CDP keys; add/store only if Elvis chooses |
| `terrahash-autopilot`                         | MG/entitlement path; not CDP Worker secrets                           |

## 5) Future: MG Path A

When Monetization Gateway closed beta unlocks:

1. Keep this hostname or attach MG rules per `docs/monetization-gateway.md`.
2. Leave Autopilot origin on `PAYMENT-CONTEXT` JWKS validation.
3. Prefer flipping settle ownership to MG; Path B can remain off
   (`X402_SETTLE_MODE=stub`) once Path A is live.

## Rollback

1. Set `X402_SETTLE_MODE=stub` and redeploy (paid path closes; health remains).
2. Remove Worker secrets if compromised (then mint/rotate CDP).
3. Never retarget apex / www / Autopilot Tunnel hostnames as part of rollback.

## Explicit non-actions

- No MG live rule / settle enablement without founder OK
- No Autopilot Tunnel hostname changes
- No apex / www DNS changes
- No edge-gateway `ORIGIN_BASE_URL` changes
- No CDP secret mint/revoke/paste by agents
- No live paid settle without Elvis secrets + wallet + explicit OK
- No staging/production `wrangler deploy` from a config-defaults PR alone —
  merge may land; apply waits on Elvis yes (F-06 / TA-242)
