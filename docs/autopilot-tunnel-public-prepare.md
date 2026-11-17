# Autopilot Tunnel + public Worker — PREPARE ONLY (E7)

> **PREPARE ONLY.** No Wrangler deploy, DNS create/retarget, Tunnel create, or
> `workers_dev` enablement from this document.

Terraform owns Tunnel IaC (`terrahash-terraform`). Ansible owns the in-cluster
`cloudflared` connector (`terrahash-ansible`). This repo owns the edge Worker.

Canonical hostname lock: Project store
`docs/rynocrypto-mvp-cloudflare-hostnames.md` (names accepted; DNS provisional).

## Locked FQDNs (rynocrypto.com)

| Slot         | FQDN                        | Role in this repo                                                                               |
| ------------ | --------------------------- | ----------------------------------------------------------------------------------------------- |
| Worker       | `api.rynocrypto.com`        | Intended **custom domain** for `public-staging` (attach at deploy; not committed as live route) |
| Nexus origin | `origin.api.rynocrypto.com` | Future `ORIGIN_BASE_URL` **only after** Tunnel origin verified — **keep empty in git**          |
| MCP          | `mcp.rynocrypto.com`        | Tunnel product hostname (not Worker-owned)                                                      |
| A2A          | `a2a.rynocrypto.com`        | Tunnel product hostname (not Worker-owned)                                                      |
| BTC Insights | `insights.rynocrypto.com`   | Tunnel product hostname (not Worker-owned)                                                      |

**Hard rules**

1. No LB11 public product origin. Never set `ORIGIN_BASE_URL` to LB11 / Traefik public A/AAAA.
2. Wave 0: do **not** set `ORIGIN_BASE_URL` until Tunnel `origin.api.rynocrypto.com` is verified.
3. Public path uses `EDGE_PRINCIPAL_ID=public-edge` + `MONETIZATION_GATEWAY_MODE=allowlisted` — never ship `local` + `stub` once public.
4. Admin UI / Keycloak / mcp-gateway management stay Tailscale-only.

## `public-staging` fail-closed today

| Knob                        | Committed value                                                                                                                | Until                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Worker `name`               | Live: `terrahash-edge-gateway-public-staging` (CI `production`); sketch env `public-staging` may still show `setup-required-…` | Elvis-approved live script name                                   |
| `account_id`                | Live production uses the rynocrypto.com zone account; sketch envs may still show `REPLACE_WITH_…`                              | Elvis account ID + `CLOUDFLARE_ACCOUNT_ID` env secret             |
| Custom domain               | unset (intended: `api.rynocrypto.com`)                                                                                         | Elvis apply / deploy authorization                                |
| `ORIGIN_BASE_URL`           | `""`                                                                                                                           | Tunnel origin verified → then `https://origin.api.rynocrypto.com` |
| `workers_dev`               | `false`                                                                                                                        | Always stay false for public-staging                              |
| `EDGE_PRINCIPAL_ID`         | `public-edge`                                                                                                                  | S7 / Wave 0                                                       |
| `MONETIZATION_GATEWAY_MODE` | `allowlisted`                                                                                                                  | S7 / Path A                                                       |
| `ORIGIN_PROXY_PATHS`        | `/v1/invocations`                                                                                                              | Never widen                                                       |

## Q5 order

1. Autopilot Worker (`public-staging` @ `api.rynocrypto.com`) first
2. MCP / A2A host clients (`mcp` / `a2a`)
3. BTC Insights separate hostname (`insights`)

## Zone / account (Elvis 2026-11-15)

- E7 product zone: **`rynocrypto.com` only**
- Verified Ryno Crypto CF account has **0 zones** — `rynocrypto.com` is **not** there
- Live zone state **unverified** — prepare PRs only; **no DNS/CF mutate**

## Elvis blockers (this repo)

| #   | Input                                                                                 | Blocks                             |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------- |
| C1  | Cloudflare **account ID that owns `rynocrypto.com`** (not the empty verified account) | Wrangler `account_id`              |
| C2  | Approved Worker script name (drop `setup-required-…`)                                 | Deploy                             |
| C3  | Explicit apply/deploy OK                                                              | Custom domain `api.rynocrypto.com` |
| C4  | Tunnel origin verified                                                                | Setting `ORIGIN_BASE_URL`          |
| C5  | `ORIGIN_AUTH_SECRET` in Worker secrets (BWS)                                          | End-to-end origin auth             |
| C6  | Access emails before Access enable (keep Access off until then)                       | Apply Access                       |
| C7  | Access service token + Service Auth on `origin.api` + Worker `CF_ACCESS_*` secrets    | Worker→origin past Access (E7)     |

## Related

- [`controlled-public-origin.md`](./controlled-public-origin.md)
- [`origin-proxy.md`](./origin-proxy.md)
- [`monetization-gateway.md`](./monetization-gateway.md)
- [`service-catalog.md`](./service-catalog.md) (Tunnel/Access still documentation-only)
