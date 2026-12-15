# Runbook — x402 root → discovery Single Redirect

**Status:** desired-state file only. **Do not apply** without Elvis approval after
`terrahash-x402-discovery` is live on `discovery.rynocrypto.com`.

Desired state: [`infra/cloudflare/x402-root-redirect.json`](../../infra/cloudflare/x402-root-redirect.json).

## Why this is safe

- Gateway `GET /` today is **404** (no root handler). Discovery-like paths on
  the gateway (`/skill.md`, `/llms.txt`, `/openapi.json`, `/.well-known/*`) are
  also 404. CDP Bazaar indexes `/v1/paid/...` resource URLs, not `/`.
- Expression matches **only** `http.host eq "x402.rynocrypto.com"` + path `/` +
  methods `GET`/`HEAD`. `POST /v1/paid/...` and all other paths are unchanged.
- Single Redirects use phase `http_request_dynamic_redirect`, the **first**
  application-layer request phase in Cloudflare’s Ruleset Engine
  ([phases list](https://developers.cloudflare.com/ruleset-engine/reference/phases-list/)).
  Matching redirects terminate before later Rules products and before the
  Worker custom-domain origin runs
  ([URL forwarding](https://developers.cloudflare.com/rules/url-forwarding/)).

## Apply (Dashboard or API)

Prerequisites:

1. Worker `terrahash-x402-discovery` deployed.
2. Custom domain `discovery.rynocrypto.com` serving HTTPS 200 on `/`.
3. DevOps confirmed still **no** conflicting dynamic-redirect rule (inventory
   2026-12-14: no entrypoint yet).

### Dashboard

1. Zone `rynocrypto.com` → **Rules** → **Redirect Rules** → Create.
2. Expression (edit as text):

   ```
   (http.host eq "x402.rynocrypto.com" and http.request.uri.path eq "/" and http.request.method in {"GET" "HEAD"})
   ```

3. Action: Dynamic/Static redirect to `https://discovery.rynocrypto.com/`
4. Status code: **302** (switch to 301 only after proven)
5. Preserve query string: **off**
6. Deploy / save

### API

Follow
[Create a redirect rule via API](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-api/):
create (or update) the zone entrypoint ruleset for phase
`http_request_dynamic_redirect` with the rule object from
`infra/cloudflare/x402-root-redirect.json`. Permission: **Zone > Single Redirect > Edit**.

## Verify

```sh
# Discovery host
curl -sI https://discovery.rynocrypto.com/ | head -n 5

# Root redirect (expect 302 Location: https://discovery.rynocrypto.com/)
curl -sI https://x402.rynocrypto.com/ | head -n 10

# Paid path unchanged (expect 402 + payment-required; unpaid only)
curl -sD - -o /dev/null -X POST https://x402.rynocrypto.com/v1/paid/mcp/btc-insights \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pool_hashrate","arguments":{"currency_type":"BTC"}}}' \
  | grep -iE 'HTTP/|payment-required|location'

# Other gateway paths
curl -sI https://x402.rynocrypto.com/healthz | head -n 5
```

Also run package smoke:

```sh
npm run smoke:post-deploy -w @terrahash/x402-discovery -- baseline   # before redirect
npm run smoke:post-deploy -w @terrahash/x402-discovery -- compare    # after
```

## Rollback

1. Delete this Single Redirect rule (or the phase entrypoint if it only
   contains this rule).
2. Confirm `GET https://x402.rynocrypto.com/` returns gateway **404** again.
3. Only then remove the discovery custom domain / delete the discovery Worker
   if retiring the site.

Leave `terrahash-x402.rynocrypto.com` and the gateway Worker untouched.
