# Conflict report — x402 discovery Worker

Inventory before hostname binding. Repo inventory + DevOps read-only Cloudflare snapshot (2026-12-14 ~5:04 PM MT). **Nothing was written or deployed by this PR.**

## Verdict

| Host / path                                                                                | Overlap with discovery Worker?                                                                     |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `discovery.rynocrypto.com`                                                                 | **No overlap** — no DNS record yet; free for new exact custom domain                               |
| `x402.rynocrypto.com` (all paths except exact `/`)                                         | **No path takeover** — stays on gateway; discovery does not bind this host                         |
| `x402.rynocrypto.com/` GET/HEAD only                                                       | **Planned zone redirect** (file-only) → discovery; does not change Worker ownership of other paths |
| Gateway `/v1/paid/*`, `/healthz`                                                           | **No overlap**                                                                                     |
| Gateway discovery-like paths (`/skill.md`, `/llms.txt`, `/openapi.json`, `/.well-known/*`) | **No overlap** — gateway returns 404 today                                                         |

**Stop condition for binding `x402.rynocrypto.com` as discovery custom domain:** still stopped (gateway already owns that custom domain). Elvis chose **separate subdomain** instead.

## Repo inventory (wrangler / Worker / rynocrypto.com)

| Config                                             | Worker name(s)                                                         | Routes / custom domains                                               | Bindings touching rynocrypto                                                                                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/x402-gateway/wrangler.json`                  | `terrahash-x402-gateway-local`, `-staging`, **`-production`**          | production: `{ pattern: "x402.rynocrypto.com", custom_domain: true }` | `REGISTRY_GATEWAY` service → registry proxy; `SESSION_LEDGER` DO; vars include `KEYCLOAK_*`, `REGISTRY_GATEWAY_BASE_URL=https://mcp-gateway.rynocrypto.com` |
| `apps/edge-gateway/wrangler.json`                  | local / staging placeholders / `terrahash-edge-gateway-public-staging` | **no routes in file** (api.rynocrypto.com Dashboard-managed per docs) | `ASSETS`; origin vars                                                                                                                                       |
| `apps/registry-gateway-proxy/wrangler.json`        | local / staging / production                                           | **no routes** (service-binding only)                                  | vars `ALLOWED_REGISTRY_HOST=mcp-gateway.rynocrypto.com`                                                                                                     |
| `apps/rynocrypto-site/wrangler.json`               | `rynocrypto-site`                                                      | none in file (live routes per DevOps)                                 | `ASSETS`                                                                                                                                                    |
| `third-party/skills.upstream/wrangler.json`        | (upstream skill sample)                                                | n/a                                                                   | n/a                                                                                                                                                         |
| **`apps/x402-discovery/wrangler.jsonc` (this PR)** | **`terrahash-x402-discovery`**                                         | **`discovery.rynocrypto.com` custom_domain**                          | **none**                                                                                                                                                    |

### Gateway paths served (code)

From `apps/x402-gateway/src/index.ts` + CDP/session modules:

| Path                                                           | Behavior                          |
| -------------------------------------------------------------- | --------------------------------- |
| `GET /healthz`                                                 | 200 health JSON                   |
| `GET /v1/paid/ping`                                            | CDP Path B paid ping (when armed) |
| `GET /v1/paid/insights/network-overview`                       | product path (flags)              |
| `POST /v1/paid/:kind/:slug` (e.g. `/v1/paid/mcp/btc-insights`) | session MCP/agent                 |
| **everything else including `GET /`**                          | **404**                           |

Production unpaid probes (2026-12-14): `/` 404; `/skill.md` 404; `/llms.txt` 404; `/openapi.json` 404; `/.well-known/mcp/server-card.json` 404; `/healthz` 200; MCP discover/tools/list 200; unpaid tools/call 402 + `PAYMENT-REQUIRED`.

### Docs-noted hostnames (not all in wrangler)

From `docs/runbooks/x402-cutover.md` / public-hostname: `rynocrypto.com`, `www`, `api`, `origin.api`, `mcp`, `a2a`, `insights`, `mcp-gateway`, canonical `x402`, legacy `terrahash-x402`.

## DevOps Cloudflare inventory (GET only, 2026-12-14 5:04 PM MT)

- Zone `rynocrypto.com` (Pro), id documented elsewhere as `3e37525faa29709ca15b87f739c881cb`.
- **x402.rynocrypto.com:** custom domain on `terrahash-x402-gateway-production`, AAAA `100::` proxied, **no routes**, no wildcard.
- **discovery.rynocrypto.com:** **no DNS record** (safe to attach as Worker custom domain).
- DNS: 34 records, **no wildcards**.
- Routes: `rynocrypto.com/*` + `www.rynocrypto.com/*` → `rynocrypto-site`; apex `/llms.txt`, `/llms-full.txt`, `/robots.txt`, `/sitemap.xml` → `seo-geo-optimizer`; `compare.rynocrypto.com/*` → `reverse-proxy-rynocrypto`.
- Custom domains: `x402` → gateway; `api` → `terrahash-edge-gateway-public-staging`; plus `cryptdns.cc` / `www.cryptdns.cc`.
- Zone rulesets: OWASP Core + Cloudflare Managed; leaked-credential rate limit; disabled 301 apex→hashgrid.net; ENG-60 config rule on mcp-gateway.
- **No zone `http_request_dynamic_redirect` entrypoint yet.** No bulk redirects, page rules, cache, origin, or transform rules.
- `terrahash-x402.rynocrypto.com`: proxied CNAME to gateway workers.dev — **leave untouched**.

## Root redirect design (not applied)

Desired state: `infra/cloudflare/x402-root-redirect.json`.

- Expression: `(http.host eq "x402.rynocrypto.com" and http.request.uri.path eq "/" and http.request.method in {"GET" "HEAD"})`
- 302 → `https://discovery.rynocrypto.com/`, `preserve_query_string: false`
- **Precedence:** Cloudflare Ruleset Engine lists `http_request_dynamic_redirect` (Single Redirects) as the **first** application-layer request phase ([phases list](https://developers.cloudflare.com/ruleset-engine/reference/phases-list/)). URL forwarding docs place Single Redirects first among Rules products ([redirects](https://developers.cloudflare.com/rules/url-forwarding/)). Matching redirect terminates before Workers custom-domain origin runs — so gateway is not invoked for exact `/` GET/HEAD after apply.
- **Gateway `/` today:** 404; no Bazaar/CDP dependency on `/` (Bazaar uses `/v1/paid/...` resource URLs).

## Could not verify live from this agent

- Live Dashboard confirmation of every DNS row (used DevOps GET summary).
- Live ruleset IDs after apply (not applied).
- Post-deploy TLS for `discovery.rynocrypto.com` (not deployed).
