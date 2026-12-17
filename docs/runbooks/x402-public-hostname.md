# Canonical public hostname — `x402.rynocrypto.com`

**Goal:** Serve production Worker `terrahash-x402-gateway-production` on
`https://x402.rynocrypto.com` without disabling `*.workers.dev`.

**Canonical public URL:** `https://x402.rynocrypto.com`  
**Legacy / broken:** `https://terrahash-x402.rynocrypto.com` (historically
**522**; do not treat as customer brand URL)  
**Operator / authoritative until cutover lands:**  
`https://terrahash-x402-gateway-production.elvis-nuno.workers.dev`

Checked-in intent lives in `apps/x402-gateway/wrangler.json` production
`routes` (`custom_domain: true` for `x402.rynocrypto.com`) with
`workers_dev: true`. **Git merge does not mutate Cloudflare.** Apply needs a
separate Elvis OK.

## Pins

| Field             | Value                                                 |
| ----------------- | ----------------------------------------------------- |
| Zone              | `rynocrypto.com` / `3e37525faa29709ca15b87f739c881cb` |
| Account           | Proton `e6537b26b3f9444de8e670aa4442fd6e`             |
| Workers subdomain | `elvis-nuno`                                          |
| Worker script     | `terrahash-x402-gateway-production`                   |
| Custom domain     | `x402.rynocrypto.com`                                 |
| workers.dev       | **keep enabled**                                      |

## Elvis OK asks (CF mutate)

Ask Elvis for **one** of the following (prefer A):

### A — Preferred: Dashboard / API custom domain only (no Worker code deploy)

1. Workers → `terrahash-x402-gateway-production` → **Settings** →
   **Domains & Routes** → **Add** → **Custom Domain**.
2. Hostname: `x402.rynocrypto.com`.
3. Confirm Cloudflare creates the zone DNS + certificate for that hostname.
4. Confirm `workers_dev` / the workers.dev route stays **on**.
5. Do **not** change other hostnames (`api`, `origin.api`, `mcp`, `a2a`,
   `insights`, `mcp-gateway`, apex/`www`).
6. Do **not** recreate deleted legacy `terrahash-x402-worker-production`.
7. Optional later: leave `terrahash-x402.rynocrypto.com` alone or document a
   separate repair/redirect OK — out of this hostname’s critical path.

### B — Wrangler apply of checked-in `routes` (higher risk)

Only with an explicit Elvis OK that also covers **arm preservation**:

- Checked-in production Wrangler vars are still stub / product fail-closed.
- A naive `wrangler deploy --env production` can clobber live CDP / product /
  paid-MCP runtime flags present on the armed Worker.
- Prefer option A unless the apply packet includes keep-vars + post-deploy
  settings read-back / PATCH plan that preserves the live arm.

## Preflight (read-only)

```bash
UA='Mozilla/5.0 (compatible; TerraHashGate2/1.0)'
DEV=https://terrahash-x402-gateway-production.elvis-nuno.workers.dev
BRAND=https://x402.rynocrypto.com

dig +short x402.rynocrypto.com CNAME
dig +short x402.rynocrypto.com A

curl -sS -D - -o /tmp/x402-dev-healthz.body -A "$UA" "$DEV/healthz"
# Brand before apply: expect NXDOMAIN / no certificate / not Worker
curl -sS -D - -o /tmp/x402-brand-healthz.body -A "$UA" --max-time 15 \
  "$BRAND/healthz" || true
```

## Post-apply verify plan (unpaid only — no paid probe)

Mozilla UA required (default Hermes UA can hit CF **1010**).

```bash
UA='Mozilla/5.0 (compatible; TerraHashGate2/1.0)'
BRAND=https://x402.rynocrypto.com
DEV=https://terrahash-x402-gateway-production.elvis-nuno.workers.dev

# 1) healthz — PASS = 200; settle mode cdp (names only)
curl -sS -D - -o /tmp/brand-healthz.body -A "$UA" "$BRAND/healthz"

# 2) unpaid product challenge — PASS = 402 + PAYMENT-REQUIRED
curl -sS -D /tmp/brand-product.hdr -o /tmp/brand-product.body \
  -A "$UA" -H 'Accept: application/json' \
  "$BRAND/v1/paid/insights/network-overview"

# 3) unpaid MCP challenge — PASS = 402 + PAYMENT-REQUIRED
# Prefer allowlisted tools/call body (prefs: never bare tools/call).
curl -sS -D /tmp/brand-mcp.hdr -o /tmp/brand-mcp.body \
  -A "$UA" \
  -H 'Accept: application/json' \
  -H 'Content-Type: application/json' \
  -H 'Mcp-Method: tools/call' \
  -X POST "$BRAND/v1/paid/mcp/btc-insights" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pool_hashrate","arguments":{"currency_type":"BTC"}}}'

# 4) workers.dev still healthy (must not break)
curl -sS -D - -o /tmp/dev-healthz.body -A "$UA" "$DEV/healthz"
```

| Probe                    | Pass                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------- |
| Brand `/healthz`         | **200**; `service=x402-gateway`; `x402_settle_mode=cdp`                                            |
| Brand unpaid product     | **402** + `PAYMENT-REQUIRED`; network `eip155:8453`; amount `10000`; payTo last-4 `CaC4`           |
| Brand unpaid MCP         | **402** + `PAYMENT-REQUIRED`; network `eip155:8453`; amount `5000` (`$0.005`); payTo last-4 `CaC4` |
| workers.dev `/healthz`   | Still **200** (workers.dev not disabled)                                                           |
| workers.dev `/v1/paid/*` | **404**. Paid routes are not answered on workers.dev.                                              |

**Hard HOLDs:** no settle / `INITIATE` / payment signature; no paid MCP spend;
no apex/`www` / Tunnel hostname edits; no Worker settings PATCH unless a
separate Elvis OK names it.

## Rollback

1. Remove Custom Domain `x402.rynocrypto.com` from the Worker (Dashboard /
   API).
2. Delete the auto-created DNS record for `x402` if it remains.
3. Confirm workers.dev `/healthz` still **200**.
