# terrahash-cloudflare — architecture

> Source repo: `Ryno-Crypto-Mining-Services/terrahash-cloudflare` (private), `main` @ `e128265a43f8653096022ccfb8a1ac8f26e68ae8`
> Source paths: `README.md`, `apps/` (listing), `apps/edge-gateway/src/index.ts`, `apps/x402-gateway/src/index.ts`, `apps/x402-gateway/src/` (listing), `apps/registry-gateway-proxy/src/index.ts`, `apps/x402-discovery/src/worker.js`, `apps/rynocrypto-site/worker.js`, `docs/architecture.md`
> Date: 2026-12-17 · Author agent: Technical Writer
> Status: PROPOSAL for `docs/architecture.md`. Not merged. Needs Tech Lead accuracy review and Elvis approval before any PR.
> Layout: per Elvis's decision on 2026-12-17 (10:22 PM MT), the primary architecture diagram is inline in the `## Architecture` section of `README.md`. This page holds the secondary flows, tables and provenance.

Note: refreshed to `main` @ `e128265a43f8653096022ccfb8a1ac8f26e68ae8` after Tech Lead review. PR #137 (path-filtered Worker deploy workflows, 2026-12-17 22:28 MT) changed only `.github/workflows/`, `docs/github-setup.md` and `scripts/`; `apps/x402-gateway/src/index.ts` and root `README.md` are unchanged from `93dac99a`.

Labels: `[VERIFIED IMPLEMENTATION]`, `[DOCUMENTED, unverified]`, `[UNKNOWN]`. Deployment state of each Worker is [UNKNOWN] from code alone.

## Primary diagram

The primary architecture diagram is inline in the `## Architecture` section of [`README.md`](../README.md). The tables below describe the same components. Dashed edges are conditional on configuration flags. Hostnames are intentionally omitted.

## Components

| Worker | Evidence | Verified behavior | Label |
|---|---|---|---|
| edge-gateway | `apps/edge-gateway/src/index.ts` | `GET /healthz`; `GET /demo.json` from ASSETS; `shouldProxyPath` routes to authenticated origin proxy; proxy returns 402 if PAYMENT-CONTEXT missing/invalid in allowlisted MG mode, 413 over 1 MiB, 503 if origin config incomplete, 502 if origin unreachable; else 404 | [VERIFIED IMPLEMENTATION] |
| x402-gateway | `apps/x402-gateway/src/index.ts` | `GET /healthz`; paid paths 404 on workers.dev; CDP handler when `settleMode === "cdp"`; paid session paths 404 unless registry base URL, Keycloak token URL, session key and payment-context signing key are set and mode is not stub; 503 if session ledger unavailable; default 404 | [VERIFIED IMPLEMENTATION] |
| x402-gateway storage | `index.ts` exports `SessionLedgerDO` | Durable Object for spent payment digests | [VERIFIED IMPLEMENTATION] (export); binding per environment [UNKNOWN] |
| registry-gateway-proxy | `apps/registry-gateway-proxy/src/index.ts` | Service-binding target; path prefix `/registry/`; methods GET, HEAD, POST, DELETE; header allowlist; 403 otherwise, 405 on bad method | [VERIFIED IMPLEMENTATION] |
| x402-discovery | `apps/x402-discovery/src/worker.js` | Static routes from generated table; GET/HEAD only (405 otherwise); 404 unknown; comment: "No bindings, no proxy, no payments, never HTTP 402." | [VERIFIED IMPLEMENTATION] |
| rynocrypto-site | `apps/rynocrypto-site/worker.js` | 301 from `www.` host to apex; POST `/beta` redirects 303 to `/beta`; beta handler; otherwise ASSETS; security headers | [VERIFIED IMPLEMENTATION] |

## Overlap with other repos

- `apps/x402-discovery` is authoritative over the separate repo `terrahash-x402-discovery`, per Elvis's decision on 2026-12-17 (10:22 PM MT). That decision also names it the live discovery Worker; the live-deploy status is Elvis's statement, not independently verified in code here.
