# Rollback and recovery

No deployment or version history exists for this foundation, and no executable
rollback workflow is provided. For an approved Worker deployment, use the
version rollback mechanism supported by the pinned Wrangler release and review
the current official reference before acting:
https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/.

An application Worker rollback does not revert data in R2, KV, D1, Durable
Objects, queues, external backends, DNS, Access, or other state. This scaffold
does not configure those services. Do not invent a version ID or treat Worker
rollback as data recovery. Have the service owner determine a state recovery
plan before enabling any stateful integration.

## S7 controlled public origin (config rollback)

If a public hostname was enabled:

1. Remove the custom DNS / Worker route.
2. Redeploy with `ORIGIN_BASE_URL=""` (proxy off) — committed defaults already
   keep this empty.
3. Detach any Monetization Gateway Dashboard rule.
4. Rotate `ORIGIN_AUTH_SECRET` if exposure is suspected.

Details: [`../controlled-public-origin.md`](../controlled-public-origin.md).

## ENG-60 mcp-gateway token BIC exception

To undo the narrow Configuration Rule that turns BIC off only for Keycloak
token POSTs on `mcp-gateway.rynocrypto.com`, delete that ruleset/rule — do not
change zone-wide Browser Integrity Check. Full identifiers and probe steps:
[`mcp-gateway-token-bic.md`](./mcp-gateway-token-bic.md).
