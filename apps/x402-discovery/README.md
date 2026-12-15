# `@terrahash/x402-discovery`

Additive, read-only discovery Worker for TerraHash x402-consumable services.

- **Worker name:** `terrahash-x402-discovery`
- **Hostname:** `discovery.rynocrypto.com` (exact custom domain)
- **Paid MCP stays on:** `https://x402.rynocrypto.com/v1/paid/mcp/btc-insights`
- **No bindings**, never returns HTTP 402, no proxy to the gateway
- **This package does not deploy** — Elvis / DevOps apply after approval

## Local development

```sh
# from repo root
npm ci
npm run build -w @terrahash/x402-discovery
npm run test -w @terrahash/x402-discovery
npm run dev -w @terrahash/x402-discovery
# wrangler dev on http://127.0.0.1:8791
```

Optional local route curl (with `wrangler dev` running):

```sh
npm run curl:routes -w @terrahash/x402-discovery
```

## How to add a service

1. Add an entry to `content/services.json`.
2. If live with tools, add `content/tools/<id>-tools.json` and point `toolsCatalogPath`.
3. For `status: "planned"`: no `endpointUrl`, no `pricing`, no capability claims.
4. Run `npm run build -w @terrahash/x402-discovery` and tests.
5. No Worker code changes required for registry-only additions.

## Deploy steps (Elvis / DevOps — not this PR)

See **Pre-deploy checklist** below and
[`docs/runbooks/x402-discovery-redirect.md`](../../docs/runbooks/x402-discovery-redirect.md).

1. Confirm conflict report: `discovery.rynocrypto.com` still free; gateway still owns `x402.rynocrypto.com`.
2. `wrangler deploy --config apps/x402-discovery/wrangler.jsonc` (creates Worker + custom domain DNS/cert).
3. Discovery host smoke (all routes 200):
   `DISCOVERY_BASE=https://discovery.rynocrypto.com npm run smoke:post-deploy -w @terrahash/x402-discovery -- discovery`
   (or `DISCOVERY_BASE=https://discovery.rynocrypto.com npm run curl:routes -w @terrahash/x402-discovery`).
4. Capture **gateway** unpaid baseline (before redirect):
   `npm run smoke:post-deploy -w @terrahash/x402-discovery -- baseline`
5. Apply zone Single Redirect from `infra/cloudflare/x402-root-redirect.json` (**not** applied by CI).
6. Gateway compare (root must be 302 → discovery; paid MCP unpaid `tools/call` still 402 + `PAYMENT-REQUIRED`):
   `npm run smoke:post-deploy -w @terrahash/x402-discovery -- compare`

Dry-run only from agents: `wrangler deploy --dry-run`.

## Rollback

1. **Delete the redirect rule first** (restore prior `GET https://x402.rynocrypto.com/` → gateway 404).
2. Remove custom domain `discovery.rynocrypto.com` from `terrahash-x402-discovery`.
3. Delete Worker `terrahash-x402-discovery`.
4. Do not touch gateway Worker, `terrahash-x402.rynocrypto.com`, or other zone rules.

## Post-deploy smoke (unpaid only)

```sh
# 1) Discovery routes on the new host
DISCOVERY_BASE=https://discovery.rynocrypto.com npm run smoke:post-deploy -w @terrahash/x402-discovery -- discovery

# 2) Gateway unpaid baseline (before redirect), then compare after redirect
npm run smoke:post-deploy -w @terrahash/x402-discovery -- baseline
# … apply redirect …
npm run smoke:post-deploy -w @terrahash/x402-discovery -- compare
```

Never pays, signs, or calls facilitator `/validate`.

## Pre-deploy checklist

- [ ] Read `CONFLICT_REPORT.md` — repo + DevOps inventory; `discovery.rynocrypto.com` no DNS yet
- [ ] Confirm `wrangler.jsonc`: name `terrahash-x402-discovery`, single route `discovery.rynocrypto.com` + `custom_domain: true`, `workers_dev: false`, **no** bindings/wildcards/observability
- [ ] `npm test -w @terrahash/x402-discovery` and gateway tests still green
- [ ] `wrangler deploy --dry-run` succeeds locally
- [ ] Elvis OK for: (a) deploy discovery Worker+domain, (b) create redirect rule
- [ ] Apply order: Worker+domain → discovery smoke → redirect → gateway unpaid smoke
- [ ] Rollback plan understood (redirect first)

## Related files

| Path                                       | Role                           |
| ------------------------------------------ | ------------------------------ |
| `content/services.json`                    | Source of truth                |
| `CONTENT_GAPS.md`                          | Unknowns / omissions           |
| `CONFLICT_REPORT.md`                       | Overlap inventory              |
| `infra/cloudflare/x402-root-redirect.json` | Desired redirect (not applied) |
| `docs/runbooks/x402-discovery-redirect.md` | Apply/rollback runbook         |
